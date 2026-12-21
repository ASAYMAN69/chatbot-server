import { APP_VERSION, REQUIRED_SCHEMA_VERSION } from '@chatbot/shared';
import { computeEncryptionKeyFingerprint } from '../auth/crypto.js';
import type { AppConfig } from '../config.js';
import { config as defaultConfig } from '../config.js';
import { query } from '../db/pool.js';

export interface DatabaseHealthResult {
  ok: true;
  database: string;
  schemaVersion: number;
  appVersion: string;
  schemaMatch: boolean;
  encryptionVerified: boolean;
  latencyMs: number;
}

export interface GatewayHealthResult {
  ok: true;
  status: number;
  modelCount: number | null;
  latencyMs: number;
  checkedAt: string;
}

export interface StartupPreflightResult {
  database: DatabaseHealthResult;
  gateway: GatewayHealthResult;
}

export interface CheckDatabaseOptions {
  expectedAppVersion?: string;
  expectedSchemaVersion?: number;
  encryptionKey?: string;
}

export interface CheckGatewayOptions {
  upstreamBaseUrl: string;
  upstreamApiKey: string;
  upstreamAnthropicVersion: string;
  timeoutMs?: number;
}

const GATEWAY_CACHE_TTL_MS = 30_000;
let cachedGatewayHealth: { result: GatewayHealthResult; expiresAt: number } | null = null;

export function getCachedGatewayHealth(): GatewayHealthResult | null {
  if (!cachedGatewayHealth) {
    return null;
  }
  if (cachedGatewayHealth.expiresAt <= Date.now()) {
    return null;
  }
  return cachedGatewayHealth.result;
}

export function setCachedGatewayHealth(result: GatewayHealthResult): void {
  cachedGatewayHealth = {
    result,
    expiresAt: Date.now() + GATEWAY_CACHE_TTL_MS,
  };
}

export function clearCachedGatewayHealth(): void {
  cachedGatewayHealth = null;
}

export function formatErrorMessage(err: unknown): string {
  if (err instanceof AggregateError && err.errors.length > 0) {
    const inner = err.errors
      .slice(0, 4)
      .map((e) => (e instanceof Error ? e.message : String(e)))
      .filter(Boolean)
      .join('; ');
    return inner || err.message || 'AggregateError';
  }
  if (err instanceof Error) {
    return err.message || err.name;
  }
  return String(err);
}

export async function checkDatabaseHealth(
  options: CheckDatabaseOptions = {},
): Promise<DatabaseHealthResult> {
  const expectedAppVersion = options.expectedAppVersion ?? APP_VERSION;
  const expectedSchemaVersion = options.expectedSchemaVersion ?? REQUIRED_SCHEMA_VERSION;
  const encryptionKey = options.encryptionKey ?? defaultConfig.encryptionKey;

  const startMs = Date.now();
  let dbName = '';
  try {
    const pingRes = await query<{ db_name: string }>('SELECT current_database() AS db_name');
    dbName = pingRes.rows[0]?.db_name ?? '';
  } catch (err) {
    throw new Error(
      `Database health check failed (connection/credentials): ${formatErrorMessage(err)}`,
    );
  }

  let metaRow:
    | {
        schema_version: number | string;
        app_version: string;
        encryption_key_fingerprint: string;
      }
    | undefined;

  try {
    const metaRes = await query<{
      schema_version: number | string;
      app_version: string;
      encryption_key_fingerprint: string;
    }>(
      `SELECT schema_version, app_version, encryption_key_fingerprint
       FROM system_metadata
       WHERE id = 1
       LIMIT 1`,
    );
    metaRow = metaRes.rows[0];
  } catch (err) {
    throw new Error(
      `Database health check failed (system_metadata unreadable): ${formatErrorMessage(err)}`,
    );
  }

  if (!metaRow) {
    throw new Error(
      'Database health check failed: system_metadata row (id=1) is missing. Run migrations before starting.',
    );
  }

  const schemaVersion = Number(metaRow.schema_version);
  if (schemaVersion !== expectedSchemaVersion) {
    throw new Error(
      `Database schema version mismatch: database is v${schemaVersion}, expected v${expectedSchemaVersion} for app ${expectedAppVersion}.`,
    );
  }

  const appVersion = metaRow.app_version;
  if (appVersion !== expectedAppVersion) {
    throw new Error(
      `Database app version mismatch: database recorded ${appVersion}, expected ${expectedAppVersion}.`,
    );
  }

  const expectedFingerprint = computeEncryptionKeyFingerprint(encryptionKey);
  if (!metaRow.encryption_key_fingerprint || metaRow.encryption_key_fingerprint !== expectedFingerprint) {
    throw new Error(
      'Database encryption key fingerprint mismatch: ENCRYPTION_KEY in .env does not match database state.',
    );
  }

  return {
    ok: true,
    database: dbName,
    schemaVersion,
    appVersion,
    schemaMatch: true,
    encryptionVerified: true,
    latencyMs: Date.now() - startMs,
  };
}

export async function checkUpstreamGatewayHealth(
  opts: CheckGatewayOptions,
): Promise<GatewayHealthResult> {
  const baseUrl = opts.upstreamBaseUrl.replace(/\/+$/, '');
  const url = `${baseUrl}/v1/models`;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const startMs = Date.now();

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: {
        'x-api-key': opts.upstreamApiKey,
        'anthropic-version': opts.upstreamAnthropicVersion,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(
      `Upstream gateway health check failed (unreachable): ${formatErrorMessage(err)}`,
    );
  }

  const rawBody = await res.text().catch(() => '');

  if (res.status === 401 || res.status === 403) {
    throw new Error(
      `Upstream gateway authentication failed (HTTP ${res.status}): check UPSTREAM_API_KEY in .env`,
    );
  }

  if (!res.ok) {
    const snippet = rawBody.replace(/\s+/g, ' ').trim().slice(0, 180);
    throw new Error(
      `Upstream gateway health check failed (HTTP ${res.status})${snippet ? `: ${snippet}` : ''}`,
    );
  }

  let modelCount: number | null = null;
  if (rawBody) {
    try {
      const parsed = JSON.parse(rawBody) as { data?: unknown };
      if (Array.isArray(parsed.data)) {
        modelCount = parsed.data.length;
      }
    } catch {
      modelCount = null;
    }
  }

  return {
    ok: true,
    status: res.status,
    modelCount,
    latencyMs: Date.now() - startMs,
    checkedAt: new Date().toISOString(),
  };
}

export async function runStartupPreflight(
  cfg: AppConfig = defaultConfig,
): Promise<StartupPreflightResult> {
  let database: DatabaseHealthResult;
  try {
    database = await checkDatabaseHealth({
      expectedAppVersion: APP_VERSION,
      expectedSchemaVersion: REQUIRED_SCHEMA_VERSION,
      encryptionKey: cfg.encryptionKey,
    });
    console.log('db ok');
  } catch (err) {
    console.error('db failed', err instanceof Error ? (err.stack ?? err.message) : err);
    console.error('shutting down');
    throw err;
  }

  let gateway: GatewayHealthResult;
  try {
    gateway = await checkUpstreamGatewayHealth({
      upstreamBaseUrl: cfg.upstreamBaseUrl,
      upstreamApiKey: cfg.upstreamApiKey,
      upstreamAnthropicVersion: cfg.upstreamAnthropicVersion,
    });
    setCachedGatewayHealth(gateway);
    console.log('gateway ok');
  } catch (err) {
    console.error('gateway failed', err instanceof Error ? (err.stack ?? err.message) : err);
    console.error('shutting down');
    throw err;
  }

  return { database, gateway };
}
