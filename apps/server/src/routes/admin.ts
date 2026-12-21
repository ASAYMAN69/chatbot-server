import {
  APP_VERSION,
  ConversationsQuerySchema,
  CreateApiKeySchema,
  LoginSchema,
  LogsQuerySchema,
  REQUIRED_SCHEMA_VERSION,
  UpdateApiKeySchema,
  UpdatePricingSchema,
  UsersQuerySchema,
  type AdminSettingsResponse,
  type ApiKeyDetail,
  type ApiKeyStatus,
  type ApiKeySummary,
  type ApiRequestDetail,
  type ApiRequestSummary,
  type ConversationDetail,
  type ConversationSummary,
  type DailySeriesPoint,
  type EndUserDetail,
  type EndUserSummary,
  type OverviewStats,
  type PaginatedResponse,
  type SystemStatus,
  type TopKeyStats,
} from '@chatbot/shared';
import type { FastifyPluginAsync } from 'fastify';
import {
  decryptSecret,
  encryptSecret,
  generatePublicApiKey,
  sha256Hex,
  verifyPassword,
} from '../auth/crypto.js';
import { adminAuthGuard, createSession, destroySession } from '../auth/session.js';
import { config } from '../config.js';
import { getSystemMetadata } from '../db/migrate.js';
import { query } from '../db/pool.js';
import { invalidateKeyCache } from '../gateway/key-auth.js';
import { getGlobalPricing, updateGlobalPricing } from '../gateway/pricing.js';
import { invalidateRateLimitBucket } from '../gateway/rate-limit.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

function toIsoString(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return new Date(val).toISOString();
}

function toNullableNumber(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined) return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function roundUsd(val: string | number | null | undefined): number {
  const num = Number(val ?? 0);
  if (!Number.isFinite(num)) return 0;
  return Number(num.toFixed(8));
}

function formatKeyPrefix(secretKey: string): string {
  if (secretKey.length <= 18) {
    return `${secretKey.slice(0, 8)}…`;
  }
  return `${secretKey.slice(0, 14)}…${secretKey.slice(-4)}`;
}

interface ApiKeyAggRow {
  id: string;
  name: string;
  customer_name: string;
  key_prefix: string;
  status: ApiKeyStatus;
  rpm_limit: number | null;
  daily_request_limit: number | null;
  daily_token_limit: string | number | null;
  monthly_token_limit: string | number | null;
  max_tokens_per_request: number | null;
  input_cost_per_token: string | number | null;
  output_cost_per_token: string | number | null;
  allowed_models: string[] | null;
  allowed_origins: string[] | null;
  default_model: string | null;
  system_prompt: string | null;
  enforce_system_prompt: boolean;
  notes: string;
  last_used_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  total_requests: string | number;
  total_tokens: string | number;
  total_cost_usd: string | number;
  requests_24h: string | number;
}

function mapApiKeySummary(row: ApiKeyAggRow): ApiKeySummary {
  return {
    id: row.id,
    name: row.name,
    customerName: row.customer_name,
    keyPrefix: row.key_prefix,
    status: row.status,
    rpmLimit: row.rpm_limit,
    dailyRequestLimit: row.daily_request_limit,
    dailyTokenLimit: row.daily_token_limit !== null ? Number(row.daily_token_limit) : null,
    monthlyTokenLimit: row.monthly_token_limit !== null ? Number(row.monthly_token_limit) : null,
    maxTokensPerRequest: row.max_tokens_per_request,
    inputCostPerToken: toNullableNumber(row.input_cost_per_token),
    outputCostPerToken: toNullableNumber(row.output_cost_per_token),
    allowedModels: row.allowed_models ?? [],
    allowedOrigins: row.allowed_origins ?? [],
    defaultModel: row.default_model,
    enforceSystemPrompt: row.enforce_system_prompt,
    totalRequests: Number(row.total_requests ?? 0),
    totalTokens: Number(row.total_tokens ?? 0),
    totalCostUsd: roundUsd(row.total_cost_usd),
    requests24h: Number(row.requests_24h ?? 0),
    lastUsedAt: toIsoString(row.last_used_at),
    createdAt: toIsoString(row.created_at) ?? new Date(0).toISOString(),
    updatedAt: toIsoString(row.updated_at) ?? new Date(0).toISOString(),
  };
}

function mapApiKeyDetail(row: ApiKeyAggRow): ApiKeyDetail {
  return {
    ...mapApiKeySummary(row),
    systemPrompt: row.system_prompt,
    notes: row.notes ?? '',
  };
}

const API_KEY_SELECT_SQL = `
  SELECT
    k.id, k.name, k.customer_name, k.key_prefix, k.status,
    k.rpm_limit, k.daily_request_limit, k.daily_token_limit,
    k.monthly_token_limit, k.max_tokens_per_request,
    k.input_cost_per_token, k.output_cost_per_token,
    k.allowed_models, k.allowed_origins, k.default_model,
    k.system_prompt, k.enforce_system_prompt, k.notes,
    k.last_used_at, k.created_at, k.updated_at,
    COALESCE(stats.total_requests, 0)::int AS total_requests,
    COALESCE(stats.total_tokens, 0)::bigint AS total_tokens,
    COALESCE(stats.total_cost_usd, 0)::float8 AS total_cost_usd,
    COALESCE(stats.requests_24h, 0)::int AS requests_24h
  FROM api_keys k
  LEFT JOIN (
    SELECT
      api_key_id,
      COUNT(*)::int AS total_requests,
      COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
      COALESCE(SUM(total_cost_usd), 0)::float8 AS total_cost_usd,
      COUNT(*) FILTER (WHERE created_at >= now() - interval '24 hours')::int AS requests_24h
    FROM api_requests
    WHERE api_key_id IS NOT NULL
    GROUP BY api_key_id
  ) stats ON stats.api_key_id = k.id
`;

interface RequestRow {
  id: string;
  api_key_id: string | null;
  api_key_name: string;
  conversation_id: string | null;
  end_user_id: string | null;
  end_user_external_id: string | null;
  endpoint: string;
  model: string;
  stream: boolean;
  status_code: number;
  error_message: string | null;
  input_text_preview: string;
  output_text_preview: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  input_cost_per_token: string | number;
  output_cost_per_token: string | number;
  input_cost_usd: string | number;
  output_cost_usd: string | number;
  total_cost_usd: string | number;
  latency_ms: number;
  client_ip: string;
  origin: string;
  created_at: Date | string;
  request_payload?: Record<string, unknown>;
  response_payload?: Record<string, unknown>;
}

function mapRequestSummary(row: RequestRow): ApiRequestSummary {
  return {
    id: row.id,
    apiKeyId: row.api_key_id,
    apiKeyName: row.api_key_name,
    conversationId: row.conversation_id,
    endUserId: row.end_user_id,
    endUserExternalId: row.end_user_external_id,
    endpoint: row.endpoint,
    model: row.model,
    stream: row.stream,
    statusCode: row.status_code,
    errorMessage: row.error_message,
    inputTextPreview: row.input_text_preview,
    outputTextPreview: row.output_text_preview,
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    totalTokens: Number(row.total_tokens ?? 0),
    inputCostPerToken: Number(row.input_cost_per_token ?? 0),
    outputCostPerToken: Number(row.output_cost_per_token ?? 0),
    inputCostUsd: roundUsd(row.input_cost_usd),
    outputCostUsd: roundUsd(row.output_cost_usd),
    totalCostUsd: roundUsd(row.total_cost_usd),
    latencyMs: Number(row.latency_ms ?? 0),
    clientIp: row.client_ip,
    origin: row.origin,
    createdAt: toIsoString(row.created_at) ?? new Date(0).toISOString(),
  };
}

function mapRequestDetail(row: RequestRow): ApiRequestDetail {
  return {
    ...mapRequestSummary(row),
    requestPayload:
      row.request_payload && typeof row.request_payload === 'object' ? row.request_payload : {},
    responsePayload:
      row.response_payload && typeof row.response_payload === 'object' ? row.response_payload : {},
  };
}

interface ConversationRow {
  id: string;
  api_key_id: string;
  api_key_name: string;
  end_user_id: string | null;
  end_user_external_id: string | null;
  end_user_name: string | null;
  external_session_id: string | null;
  title: string;
  message_count: number;
  total_input_tokens: string | number;
  total_output_tokens: string | number;
  total_cost_usd: string | number;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapConversationSummary(row: ConversationRow): ConversationSummary {
  return {
    id: row.id,
    apiKeyId: row.api_key_id,
    apiKeyName: row.api_key_name,
    endUserId: row.end_user_id,
    endUserExternalId: row.end_user_external_id,
    endUserName: row.end_user_name,
    externalSessionId: row.external_session_id,
    title: row.title,
    messageCount: Number(row.message_count ?? 0),
    totalInputTokens: Number(row.total_input_tokens ?? 0),
    totalOutputTokens: Number(row.total_output_tokens ?? 0),
    totalCostUsd: roundUsd(row.total_cost_usd),
    createdAt: toIsoString(row.created_at) ?? new Date(0).toISOString(),
    updatedAt: toIsoString(row.updated_at) ?? new Date(0).toISOString(),
  };
}

interface EndUserRow {
  id: string;
  api_key_id: string;
  api_key_name: string;
  external_user_id: string;
  display_name: string | null;
  email: string | null;
  metadata: Record<string, unknown> | null;
  conversation_count: string | number;
  request_count: string | number;
  total_tokens: string | number;
  total_cost_usd: string | number;
  first_seen_at: Date | string;
  last_seen_at: Date | string;
}

function mapEndUserSummary(row: EndUserRow): EndUserSummary {
  return {
    id: row.id,
    apiKeyId: row.api_key_id,
    apiKeyName: row.api_key_name,
    externalUserId: row.external_user_id,
    displayName: row.display_name,
    email: row.email,
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    conversationCount: Number(row.conversation_count ?? 0),
    requestCount: Number(row.request_count ?? 0),
    totalTokens: Number(row.total_tokens ?? 0),
    totalCostUsd: roundUsd(row.total_cost_usd),
    firstSeenAt: toIsoString(row.first_seen_at) ?? new Date(0).toISOString(),
    lastSeenAt: toIsoString(row.last_seen_at) ?? new Date(0).toISOString(),
  };
}

async function fetchApiKeyById(id: string): Promise<ApiKeyAggRow | null> {
  const res = await query<ApiKeyAggRow>(`${API_KEY_SELECT_SQL} WHERE k.id = $1 LIMIT 1`, [id]);
  return res.rows[0] ?? null;
}

export const adminRoutes: FastifyPluginAsync = async (app) => {
  // Public login route
  app.post('/api/admin/auth/login', async (req, reply) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid username or password format' });
    }

    const { username, password } = parsed.data;
    const res = await query<{ id: string; username: string; password_hash: string }>(
      'SELECT id, username, password_hash FROM admin_users WHERE username = $1 LIMIT 1',
      [username],
    );
    const user = res.rows[0];
    if (!user) {
      return reply.code(401).send({ error: 'Invalid credentials' });
    }

    const valid = await verifyPassword(password, user.password_hash);
    if (!valid) {
      return reply.code(401).send({ error: 'Invalid credentials' });
    }

    const admin = { id: user.id, username: user.username };
    await createSession(admin, reply, req);
    return reply.code(200).send({ admin });
  });

  // Protected admin routes
  app.register(async (protectedApp) => {
    protectedApp.addHook('preHandler', adminAuthGuard);

    protectedApp.post('/api/admin/auth/logout', async (req, reply) => {
      await destroySession(req, reply);
      return reply.code(200).send({ ok: true });
    });

    protectedApp.get('/api/admin/auth/me', async (req, reply) => {
      return reply.code(200).send({ admin: req.admin });
    });

    protectedApp.get('/api/admin/overview', async (_req, reply) => {
      const [kpiRes, keyCountRes, convCountRes, userCountRes, seriesRes, topKeysRes, recentRes] =
        await Promise.all([
          query<{
            total_requests: string | number;
            requests_24h: string | number;
            total_input_tokens: string | number;
            total_output_tokens: string | number;
            total_tokens: string | number;
            total_cost_usd: string | number;
            cost_24h_usd: string | number;
            error_count: string | number;
            avg_latency_ms: string | number | null;
          }>(`
            SELECT
              COUNT(*)::int AS total_requests,
              COUNT(*) FILTER (WHERE created_at >= now() - interval '24 hours')::int AS requests_24h,
              COALESCE(SUM(input_tokens), 0)::bigint AS total_input_tokens,
              COALESCE(SUM(output_tokens), 0)::bigint AS total_output_tokens,
              COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
              COALESCE(SUM(total_cost_usd), 0)::float8 AS total_cost_usd,
              COALESCE(SUM(total_cost_usd) FILTER (WHERE created_at >= now() - interval '24 hours'), 0)::float8 AS cost_24h_usd,
              COUNT(*) FILTER (WHERE status_code >= 400)::int AS error_count,
              COALESCE(AVG(latency_ms), 0)::float8 AS avg_latency_ms
            FROM api_requests
          `),
          query<{ total_keys: string | number; active_keys: string | number }>(`
            SELECT
              COUNT(*)::int AS total_keys,
              COUNT(*) FILTER (WHERE status = 'live')::int AS active_keys
            FROM api_keys
          `),
          query<{ count: string | number }>('SELECT COUNT(*)::int AS count FROM conversations'),
          query<{ count: string | number }>('SELECT COUNT(*)::int AS count FROM end_users'),
          query<{
            day: string;
            requests: string | number;
            tokens: string | number;
            errors: string | number;
            cost_usd: string | number;
          }>(`
            WITH days AS (
              SELECT generate_series(
                (date_trunc('day', now() AT TIME ZONE 'UTC') - interval '6 days'),
                date_trunc('day', now() AT TIME ZONE 'UTC'),
                interval '1 day'
              ) AS day_ts
            )
            SELECT
              to_char(d.day_ts, 'YYYY-MM-DD') AS day,
              COUNT(r.id)::int AS requests,
              COALESCE(SUM(r.total_tokens), 0)::bigint AS tokens,
              COUNT(r.id) FILTER (WHERE r.status_code >= 400)::int AS errors,
              COALESCE(SUM(r.total_cost_usd), 0)::float8 AS cost_usd
            FROM days d
            LEFT JOIN api_requests r
              ON (r.created_at AT TIME ZONE 'UTC') >= d.day_ts
             AND (r.created_at AT TIME ZONE 'UTC') < d.day_ts + interval '1 day'
            GROUP BY d.day_ts
            ORDER BY d.day_ts ASC
          `),
          query<{
            api_key_id: string | null;
            name: string;
            customer_name: string;
            status: ApiKeyStatus | 'deleted';
            requests: string | number;
            tokens: string | number;
            errors: string | number;
            cost_usd: string | number;
          }>(`
            SELECT
              r.api_key_id,
              COALESCE(k.name, MAX(r.api_key_name_snapshot), 'Deleted Key') AS name,
              COALESCE(k.customer_name, '') AS customer_name,
              COALESCE(k.status, 'deleted') AS status,
              COUNT(*)::int AS requests,
              COALESCE(SUM(r.total_tokens), 0)::bigint AS tokens,
              COUNT(*) FILTER (WHERE r.status_code >= 400)::int AS errors,
              COALESCE(SUM(r.total_cost_usd), 0)::float8 AS cost_usd
            FROM api_requests r
            LEFT JOIN api_keys k ON k.id = r.api_key_id
            GROUP BY r.api_key_id, k.name, k.customer_name, k.status
            ORDER BY requests DESC, tokens DESC
            LIMIT 8
          `),
          query<RequestRow>(`
            SELECT
              r.id, r.api_key_id,
              COALESCE(k.name, r.api_key_name_snapshot, 'Deleted Key') AS api_key_name,
              r.conversation_id, r.end_user_id,
              eu.external_user_id AS end_user_external_id,
              r.endpoint, r.model, r.stream, r.status_code, r.error_message,
              r.input_text_preview, r.output_text_preview,
              r.input_tokens, r.output_tokens, r.total_tokens,
              r.input_cost_per_token, r.output_cost_per_token,
              r.input_cost_usd, r.output_cost_usd, r.total_cost_usd,
              r.latency_ms, r.client_ip, r.origin, r.created_at
            FROM api_requests r
            LEFT JOIN api_keys k ON k.id = r.api_key_id
            LEFT JOIN end_users eu ON eu.id = r.end_user_id
            ORDER BY r.created_at DESC
            LIMIT 10
          `),
        ]);

      const kpi = kpiRes.rows[0];
      const totalRequests = Number(kpi?.total_requests ?? 0);
      const errorCount = Number(kpi?.error_count ?? 0);
      const keyCounts = keyCountRes.rows[0];

      const dailySeries: DailySeriesPoint[] = seriesRes.rows.map((r) => ({
        date: r.day,
        requests: Number(r.requests ?? 0),
        tokens: Number(r.tokens ?? 0),
        errors: Number(r.errors ?? 0),
        costUsd: roundUsd(r.cost_usd),
      }));

      const topKeys: TopKeyStats[] = topKeysRes.rows.map((r) => ({
        apiKeyId: r.api_key_id,
        name: r.name,
        customerName: r.customer_name,
        status: r.status,
        requests: Number(r.requests ?? 0),
        tokens: Number(r.tokens ?? 0),
        errors: Number(r.errors ?? 0),
        costUsd: roundUsd(r.cost_usd),
      }));

      const stats: OverviewStats = {
        kpis: {
          totalRequests,
          requests24h: Number(kpi?.requests_24h ?? 0),
          totalInputTokens: Number(kpi?.total_input_tokens ?? 0),
          totalOutputTokens: Number(kpi?.total_output_tokens ?? 0),
          totalTokens: Number(kpi?.total_tokens ?? 0),
          totalCostUsd: roundUsd(kpi?.total_cost_usd),
          cost24hUsd: roundUsd(kpi?.cost_24h_usd),
          activeKeys: Number(keyCounts?.active_keys ?? 0),
          totalKeys: Number(keyCounts?.total_keys ?? 0),
          errorRate: totalRequests > 0 ? Math.round((errorCount / totalRequests) * 10000) / 10000 : 0,
          avgLatencyMs: Math.round(Number(kpi?.avg_latency_ms ?? 0)),
          totalConversations: Number(convCountRes.rows[0]?.count ?? 0),
          totalEndUsers: Number(userCountRes.rows[0]?.count ?? 0),
        },
        dailySeries,
        topKeys,
        recentRequests: recentRes.rows.map(mapRequestSummary),
      };

      return reply.code(200).send(stats);
    });

    // Settings (Global Pricing + System Metadata)
    protectedApp.get('/api/admin/settings', async (_req, reply) => {
      const [pricing, meta] = await Promise.all([getGlobalPricing(), getSystemMetadata()]);
      const system: SystemStatus = {
        appVersion: APP_VERSION,
        schemaVersion: meta.schemaVersion,
        requiredSchemaVersion: REQUIRED_SCHEMA_VERSION,
        encryptionKeyId: meta.encryptionKeyId,
        encryptionKeyFingerprintPrefix: meta.encryptionKeyFingerprint.slice(0, 16),
        encryptionVerified: Boolean(meta.encryptionKeyFingerprint),
        migrations: meta.migrations,
      };
      const response: AdminSettingsResponse = {
        pricing,
        system,
      };
      return reply.code(200).send(response);
    });

    protectedApp.patch('/api/admin/settings/pricing', async (req, reply) => {
      const parsed = UpdatePricingSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }

      const pricing = await updateGlobalPricing(parsed.data);
      return reply.code(200).send({ pricing });
    });

    // API Keys CRUD
    protectedApp.get('/api/admin/keys', async (_req, reply) => {
      const res = await query<ApiKeyAggRow>(`${API_KEY_SELECT_SQL} ORDER BY k.created_at DESC`);
      return reply.code(200).send({ items: res.rows.map(mapApiKeySummary) });
    });

    protectedApp.post('/api/admin/keys', async (req, reply) => {
      const parsed = CreateApiKeySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }

      const data = parsed.data;
      const secretKey = generatePublicApiKey();
      const keyPrefix = formatKeyPrefix(secretKey);
      const keyHash = sha256Hex(secretKey);
      const keyEncrypted = encryptSecret(secretKey, config.encryptionKey, config.encryptionKeyId);

      const inserted = await query<{ id: string }>(
        `INSERT INTO api_keys (
           name, customer_name, key_prefix, key_hash, key_encrypted, encryption_key_id, status,
           rpm_limit, daily_request_limit, daily_token_limit, monthly_token_limit,
           max_tokens_per_request, input_cost_per_token, output_cost_per_token,
           allowed_models, allowed_origins,
           default_model, system_prompt, enforce_system_prompt, notes
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11,
           $12, $13, $14,
           $15::text[], $16::text[],
           $17, $18, $19, $20
         )
         RETURNING id`,
        [
          data.name,
          data.customerName ?? '',
          keyPrefix,
          keyHash,
          keyEncrypted,
          config.encryptionKeyId,
          data.status ?? 'live',
          data.rpmLimit ?? null,
          data.dailyRequestLimit ?? null,
          data.dailyTokenLimit ?? null,
          data.monthlyTokenLimit ?? null,
          data.maxTokensPerRequest ?? null,
          data.inputCostPerToken ?? null,
          data.outputCostPerToken ?? null,
          data.allowedModels ?? [],
          data.allowedOrigins ?? [],
          data.defaultModel ? data.defaultModel : null,
          data.systemPrompt ?? null,
          data.enforceSystemPrompt ?? false,
          data.notes ?? '',
        ],
      );

      const newId = inserted.rows[0]?.id;
      if (!newId) {
        return reply.code(500).send({ error: 'Failed to create API key' });
      }

      const fullRow = await fetchApiKeyById(newId);
      if (!fullRow) {
        return reply.code(500).send({ error: 'Failed to load created API key' });
      }

      return reply.code(201).send({
        key: mapApiKeyDetail(fullRow),
        secretKey,
      });
    });

    protectedApp.get('/api/admin/keys/:id', async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!isValidUuid(id)) {
        return reply.code(400).send({ error: 'Invalid API key ID' });
      }

      const row = await fetchApiKeyById(id);
      if (!row) {
        return reply.code(404).send({ error: 'API key not found' });
      }

      return reply.code(200).send({ key: mapApiKeyDetail(row) });
    });

    protectedApp.post('/api/admin/keys/:id/reveal', async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!isValidUuid(id)) {
        return reply.code(400).send({ error: 'Invalid API key ID' });
      }

      const res = await query<{ key_encrypted: string }>(
        'SELECT key_encrypted FROM api_keys WHERE id = $1 LIMIT 1',
        [id],
      );
      const row = res.rows[0];
      if (!row) {
        return reply.code(404).send({ error: 'API key not found' });
      }

      const secretKey = decryptSecret(row.key_encrypted, config.encryptionKey);
      return reply.code(200).send({ secretKey });
    });

    protectedApp.patch('/api/admin/keys/:id', async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!isValidUuid(id)) {
        return reply.code(400).send({ error: 'Invalid API key ID' });
      }

      const parsed = UpdateApiKeySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Validation failed',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }

      const data = parsed.data;
      const updates: string[] = [];
      const values: unknown[] = [];

      const pushField = (column: string, value: unknown, cast = '') => {
        values.push(value);
        updates.push(`${column} = $${values.length}${cast}`);
      };

      if (data.name !== undefined) pushField('name', data.name);
      if (data.customerName !== undefined) pushField('customer_name', data.customerName);
      if (data.status !== undefined) pushField('status', data.status);
      if (data.rpmLimit !== undefined) pushField('rpm_limit', data.rpmLimit);
      if (data.dailyRequestLimit !== undefined)
        pushField('daily_request_limit', data.dailyRequestLimit);
      if (data.dailyTokenLimit !== undefined) pushField('daily_token_limit', data.dailyTokenLimit);
      if (data.monthlyTokenLimit !== undefined)
        pushField('monthly_token_limit', data.monthlyTokenLimit);
      if (data.maxTokensPerRequest !== undefined)
        pushField('max_tokens_per_request', data.maxTokensPerRequest);
      if (data.inputCostPerToken !== undefined)
        pushField('input_cost_per_token', data.inputCostPerToken);
      if (data.outputCostPerToken !== undefined)
        pushField('output_cost_per_token', data.outputCostPerToken);
      if (data.allowedModels !== undefined) pushField('allowed_models', data.allowedModels, '::text[]');
      if (data.allowedOrigins !== undefined)
        pushField('allowed_origins', data.allowedOrigins, '::text[]');
      if (data.defaultModel !== undefined)
        pushField('default_model', data.defaultModel ? data.defaultModel : null);
      if (data.systemPrompt !== undefined) pushField('system_prompt', data.systemPrompt);
      if (data.enforceSystemPrompt !== undefined)
        pushField('enforce_system_prompt', data.enforceSystemPrompt);
      if (data.notes !== undefined) pushField('notes', data.notes);

      if (updates.length === 0) {
        const existing = await fetchApiKeyById(id);
        if (!existing) {
          return reply.code(404).send({ error: 'API key not found' });
        }
        return reply.code(200).send({ key: mapApiKeyDetail(existing) });
      }

      updates.push('updated_at = now()');
      values.push(id);

      const updateRes = await query<{ key_hash: string }>(
        `UPDATE api_keys
         SET ${updates.join(', ')}
         WHERE id = $${values.length}
         RETURNING key_hash`,
        values,
      );

      const updatedRow = updateRes.rows[0];
      if (!updatedRow) {
        return reply.code(404).send({ error: 'API key not found' });
      }

      invalidateKeyCache(updatedRow.key_hash);
      if (data.status === 'revoked') {
        invalidateRateLimitBucket(id);
      }

      const fullRow = await fetchApiKeyById(id);
      if (!fullRow) {
        return reply.code(404).send({ error: 'API key not found' });
      }

      return reply.code(200).send({ key: mapApiKeyDetail(fullRow) });
    });

    protectedApp.delete('/api/admin/keys/:id', async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!isValidUuid(id)) {
        return reply.code(400).send({ error: 'Invalid API key ID' });
      }

      const deleted = await query<{ key_hash: string }>(
        'DELETE FROM api_keys WHERE id = $1 RETURNING key_hash',
        [id],
      );
      const row = deleted.rows[0];
      if (!row) {
        return reply.code(404).send({ error: 'API key not found' });
      }

      invalidateKeyCache(row.key_hash);
      invalidateRateLimitBucket(id);
      return reply.code(200).send({ ok: true });
    });

    // Logs
    protectedApp.get('/api/admin/logs', async (req, reply) => {
      const parsed = LogsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid query parameters' });
      }

      const q = parsed.data;
      const conditions: string[] = [];
      const params: unknown[] = [];

      const addParam = (val: unknown) => {
        params.push(val);
        return `$${params.length}`;
      };

      if (q.apiKeyId) {
        conditions.push(`r.api_key_id = ${addParam(q.apiKeyId)}`);
      }
      if (q.endpoint) {
        conditions.push(`r.endpoint = ${addParam(q.endpoint)}`);
      }
      if (q.statusGroup === '2xx') {
        conditions.push('r.status_code >= 200 AND r.status_code < 300');
      } else if (q.statusGroup === '4xx') {
        conditions.push('r.status_code >= 400 AND r.status_code < 500');
      } else if (q.statusGroup === '5xx') {
        conditions.push('r.status_code >= 500');
      }
      if (q.model) {
        conditions.push(`r.model ILIKE ${addParam(`%${q.model}%`)}`);
      }
      if (q.search) {
        const pattern = addParam(`%${q.search}%`);
        conditions.push(
          `(r.input_text_preview ILIKE ${pattern} OR r.output_text_preview ILIKE ${pattern} OR r.error_message ILIKE ${pattern} OR r.api_key_name_snapshot ILIKE ${pattern} OR COALESCE(eu.external_user_id, '') ILIKE ${pattern})`,
        );
      }
      if (q.dateFrom) {
        conditions.push(`r.created_at >= ${addParam(q.dateFrom)}::timestamptz`);
      }
      if (q.dateTo) {
        conditions.push(`r.created_at <= ${addParam(q.dateTo)}::timestamptz`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const offset = (q.page - 1) * q.pageSize;

      const countRes = await query<{ total: string | number }>(
        `SELECT COUNT(*)::int AS total
         FROM api_requests r
         LEFT JOIN end_users eu ON eu.id = r.end_user_id
         ${whereClause}`,
        params,
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const listParams = [...params, q.pageSize, offset];
      const rowsRes = await query<RequestRow>(
        `SELECT
           r.id, r.api_key_id,
           COALESCE(k.name, r.api_key_name_snapshot, 'Deleted Key') AS api_key_name,
           r.conversation_id, r.end_user_id,
           eu.external_user_id AS end_user_external_id,
           r.endpoint, r.model, r.stream, r.status_code, r.error_message,
           r.input_text_preview, r.output_text_preview,
           r.input_tokens, r.output_tokens, r.total_tokens,
           r.input_cost_per_token, r.output_cost_per_token,
           r.input_cost_usd, r.output_cost_usd, r.total_cost_usd,
           r.latency_ms, r.client_ip, r.origin, r.created_at
         FROM api_requests r
         LEFT JOIN api_keys k ON k.id = r.api_key_id
         LEFT JOIN end_users eu ON eu.id = r.end_user_id
         ${whereClause}
         ORDER BY r.created_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        listParams,
      );

      const response: PaginatedResponse<ApiRequestSummary> = {
        items: rowsRes.rows.map(mapRequestSummary),
        total,
        page: q.page,
        pageSize: q.pageSize,
      };
      return reply.code(200).send(response);
    });

    protectedApp.get('/api/admin/logs/:id', async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!isValidUuid(id)) {
        return reply.code(400).send({ error: 'Invalid log ID' });
      }

      const res = await query<RequestRow>(
        `SELECT
           r.id, r.api_key_id,
           COALESCE(k.name, r.api_key_name_snapshot, 'Deleted Key') AS api_key_name,
           r.conversation_id, r.end_user_id,
           eu.external_user_id AS end_user_external_id,
           r.endpoint, r.model, r.stream, r.status_code, r.error_message,
           r.request_payload, r.response_payload,
           r.input_text_preview, r.output_text_preview,
           r.input_tokens, r.output_tokens, r.total_tokens,
           r.input_cost_per_token, r.output_cost_per_token,
           r.input_cost_usd, r.output_cost_usd, r.total_cost_usd,
           r.latency_ms, r.client_ip, r.origin, r.created_at
         FROM api_requests r
         LEFT JOIN api_keys k ON k.id = r.api_key_id
         LEFT JOIN end_users eu ON eu.id = r.end_user_id
         WHERE r.id = $1
         LIMIT 1`,
        [id],
      );
      const row = res.rows[0];
      if (!row) {
        return reply.code(404).send({ error: 'Log entry not found' });
      }

      return reply.code(200).send({ log: mapRequestDetail(row) });
    });

    // Conversations
    protectedApp.get('/api/admin/conversations', async (req, reply) => {
      const parsed = ConversationsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid query parameters' });
      }

      const q = parsed.data;
      const conditions: string[] = [];
      const params: unknown[] = [];

      const addParam = (val: unknown) => {
        params.push(val);
        return `$${params.length}`;
      };

      if (q.apiKeyId) {
        conditions.push(`c.api_key_id = ${addParam(q.apiKeyId)}`);
      }
      if (q.endUserId) {
        conditions.push(`c.end_user_id = ${addParam(q.endUserId)}`);
      }
      if (q.search) {
        const pattern = addParam(`%${q.search}%`);
        conditions.push(
          `(c.title ILIKE ${pattern} OR COALESCE(c.external_session_id, '') ILIKE ${pattern} OR COALESCE(eu.external_user_id, '') ILIKE ${pattern} OR COALESCE(eu.display_name, '') ILIKE ${pattern})`,
        );
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const offset = (q.page - 1) * q.pageSize;

      const countRes = await query<{ total: string | number }>(
        `SELECT COUNT(*)::int AS total
         FROM conversations c
         LEFT JOIN end_users eu ON eu.id = c.end_user_id
         ${whereClause}`,
        params,
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const listParams = [...params, q.pageSize, offset];
      const rowsRes = await query<ConversationRow>(
        `SELECT
           c.id, c.api_key_id, k.name AS api_key_name,
           c.end_user_id, eu.external_user_id AS end_user_external_id,
           eu.display_name AS end_user_name,
           c.external_session_id, c.title, c.message_count,
           c.total_input_tokens, c.total_output_tokens, c.total_cost_usd,
           c.created_at, c.updated_at
         FROM conversations c
         INNER JOIN api_keys k ON k.id = c.api_key_id
         LEFT JOIN end_users eu ON eu.id = c.end_user_id
         ${whereClause}
         ORDER BY c.updated_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        listParams,
      );

      const response: PaginatedResponse<ConversationSummary> = {
        items: rowsRes.rows.map(mapConversationSummary),
        total,
        page: q.page,
        pageSize: q.pageSize,
      };
      return reply.code(200).send(response);
    });

    protectedApp.get('/api/admin/conversations/:id', async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!isValidUuid(id)) {
        return reply.code(400).send({ error: 'Invalid conversation ID' });
      }

      const [convRes, reqRes] = await Promise.all([
        query<ConversationRow>(
          `SELECT
             c.id, c.api_key_id, k.name AS api_key_name,
             c.end_user_id, eu.external_user_id AS end_user_external_id,
             eu.display_name AS end_user_name,
             c.external_session_id, c.title, c.message_count,
             c.total_input_tokens, c.total_output_tokens, c.total_cost_usd,
             c.created_at, c.updated_at
           FROM conversations c
           INNER JOIN api_keys k ON k.id = c.api_key_id
           LEFT JOIN end_users eu ON eu.id = c.end_user_id
           WHERE c.id = $1
           LIMIT 1`,
          [id],
        ),
        query<RequestRow>(
          `SELECT
             r.id, r.api_key_id,
             COALESCE(k.name, r.api_key_name_snapshot, 'Deleted Key') AS api_key_name,
             r.conversation_id, r.end_user_id,
             eu.external_user_id AS end_user_external_id,
             r.endpoint, r.model, r.stream, r.status_code, r.error_message,
             r.request_payload, r.response_payload,
             r.input_text_preview, r.output_text_preview,
             r.input_tokens, r.output_tokens, r.total_tokens,
             r.input_cost_per_token, r.output_cost_per_token,
             r.input_cost_usd, r.output_cost_usd, r.total_cost_usd,
             r.latency_ms, r.client_ip, r.origin, r.created_at
           FROM api_requests r
           LEFT JOIN api_keys k ON k.id = r.api_key_id
           LEFT JOIN end_users eu ON eu.id = r.end_user_id
           WHERE r.conversation_id = $1
           ORDER BY r.created_at ASC`,
          [id],
        ),
      ]);

      const convRow = convRes.rows[0];
      if (!convRow) {
        return reply.code(404).send({ error: 'Conversation not found' });
      }

      const detail: ConversationDetail = {
        conversation: mapConversationSummary(convRow),
        requests: reqRes.rows.map(mapRequestDetail),
      };
      return reply.code(200).send(detail);
    });

    // End Users
    protectedApp.get('/api/admin/users', async (req, reply) => {
      const parsed = UsersQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid query parameters' });
      }

      const q = parsed.data;
      const conditions: string[] = [];
      const params: unknown[] = [];

      const addParam = (val: unknown) => {
        params.push(val);
        return `$${params.length}`;
      };

      if (q.apiKeyId) {
        conditions.push(`eu.api_key_id = ${addParam(q.apiKeyId)}`);
      }
      if (q.search) {
        const pattern = addParam(`%${q.search}%`);
        conditions.push(
          `(eu.external_user_id ILIKE ${pattern} OR COALESCE(eu.display_name, '') ILIKE ${pattern} OR COALESCE(eu.email, '') ILIKE ${pattern})`,
        );
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const offset = (q.page - 1) * q.pageSize;

      const countRes = await query<{ total: string | number }>(
        `SELECT COUNT(*)::int AS total FROM end_users eu ${whereClause}`,
        params,
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      const listParams = [...params, q.pageSize, offset];
      const rowsRes = await query<EndUserRow>(
        `SELECT
           eu.id, eu.api_key_id, k.name AS api_key_name,
           eu.external_user_id, eu.display_name, eu.email, eu.metadata,
           COALESCE(cs.conversation_count, 0)::int AS conversation_count,
           COALESCE(rs.request_count, 0)::int AS request_count,
           COALESCE(rs.total_tokens, 0)::bigint AS total_tokens,
           COALESCE(rs.total_cost_usd, 0)::float8 AS total_cost_usd,
           eu.first_seen_at, eu.last_seen_at
         FROM end_users eu
         INNER JOIN api_keys k ON k.id = eu.api_key_id
         LEFT JOIN (
           SELECT end_user_id, COUNT(*)::int AS conversation_count
           FROM conversations
           WHERE end_user_id IS NOT NULL
           GROUP BY end_user_id
         ) cs ON cs.end_user_id = eu.id
         LEFT JOIN (
           SELECT
             end_user_id,
             COUNT(*)::int AS request_count,
             COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
             COALESCE(SUM(total_cost_usd), 0)::float8 AS total_cost_usd
           FROM api_requests
           WHERE end_user_id IS NOT NULL
           GROUP BY end_user_id
         ) rs ON rs.end_user_id = eu.id
         ${whereClause}
         ORDER BY eu.last_seen_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        listParams,
      );

      const response: PaginatedResponse<EndUserSummary> = {
        items: rowsRes.rows.map(mapEndUserSummary),
        total,
        page: q.page,
        pageSize: q.pageSize,
      };
      return reply.code(200).send(response);
    });

    protectedApp.get('/api/admin/users/:id', async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!isValidUuid(id)) {
        return reply.code(400).send({ error: 'Invalid user ID' });
      }

      const [userRes, convRes] = await Promise.all([
        query<EndUserRow>(
          `SELECT
             eu.id, eu.api_key_id, k.name AS api_key_name,
             eu.external_user_id, eu.display_name, eu.email, eu.metadata,
             COALESCE(cs.conversation_count, 0)::int AS conversation_count,
             COALESCE(rs.request_count, 0)::int AS request_count,
             COALESCE(rs.total_tokens, 0)::bigint AS total_tokens,
             COALESCE(rs.total_cost_usd, 0)::float8 AS total_cost_usd,
             eu.first_seen_at, eu.last_seen_at
           FROM end_users eu
           INNER JOIN api_keys k ON k.id = eu.api_key_id
           LEFT JOIN (
             SELECT end_user_id, COUNT(*)::int AS conversation_count
             FROM conversations
             WHERE end_user_id IS NOT NULL
             GROUP BY end_user_id
           ) cs ON cs.end_user_id = eu.id
           LEFT JOIN (
             SELECT
               end_user_id,
               COUNT(*)::int AS request_count,
               COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
               COALESCE(SUM(total_cost_usd), 0)::float8 AS total_cost_usd
             FROM api_requests
             WHERE end_user_id IS NOT NULL
             GROUP BY end_user_id
           ) rs ON rs.end_user_id = eu.id
           WHERE eu.id = $1
           LIMIT 1`,
          [id],
        ),
        query<ConversationRow>(
          `SELECT
             c.id, c.api_key_id, k.name AS api_key_name,
             c.end_user_id, eu.external_user_id AS end_user_external_id,
             eu.display_name AS end_user_name,
             c.external_session_id, c.title, c.message_count,
             c.total_input_tokens, c.total_output_tokens, c.total_cost_usd,
             c.created_at, c.updated_at
           FROM conversations c
           INNER JOIN api_keys k ON k.id = c.api_key_id
           LEFT JOIN end_users eu ON eu.id = c.end_user_id
           WHERE c.end_user_id = $1
           ORDER BY c.updated_at DESC`,
          [id],
        ),
      ]);

      const userRow = userRes.rows[0];
      if (!userRow) {
        return reply.code(404).send({ error: 'End user not found' });
      }

      const detail: EndUserDetail = {
        user: mapEndUserSummary(userRow),
        conversations: convRes.rows.map(mapConversationSummary),
      };
      return reply.code(200).send(detail);
    });
  });
};
