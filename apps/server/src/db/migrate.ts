import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { APP_VERSION, REQUIRED_SCHEMA_VERSION, type MigrationRecord } from '@chatbot/shared';
import type { PoolClient } from 'pg';
import { closePool, pool, query } from './pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIGRATION_ADVISORY_LOCK_ID = 847291042;

interface MigrationFile {
  name: string;
  schemaVersion: number;
  sql: string;
  checksum: string;
}

interface ExistingMigrationRow {
  name: string;
  schema_version?: number | null;
  app_version?: string | null;
  checksum?: string | null;
}

export interface SystemMetadataSnapshot {
  schemaVersion: number;
  appVersion: string;
  encryptionKeyId: string;
  encryptionKeyFingerprint: string;
  migrations: MigrationRecord[];
}

function resolveMigrationsDir(): string {
  const candidates = [
    path.resolve(__dirname, 'migrations'),
    path.resolve(__dirname, '../../src/db/migrations'),
    path.resolve(process.cwd(), 'src/db/migrations'),
    path.resolve(process.cwd(), 'apps/server/src/db/migrations'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      return dir;
    }
  }
  throw new Error('Could not locate database migrations directory');
}

function parseSchemaVersion(filename: string): number {
  const match = /^(\d+)_/.exec(filename);
  if (!match || !match[1]) {
    throw new Error(`Invalid migration filename "${filename}": expected numeric prefix (e.g. 001_name.sql)`);
  }
  const version = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(version) || version <= 0) {
    throw new Error(`Invalid schema version in migration filename "${filename}"`);
  }
  return version;
}

function computeSqlChecksum(sql: string): string {
  return crypto.createHash('sha256').update(sql, 'utf8').digest('hex');
}

function loadMigrationFiles(): MigrationFile[] {
  const migrationsDir = resolveMigrationsDir();
  const names = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  return names.map((name) => {
    const sql = fs.readFileSync(path.join(migrationsDir, name), 'utf8');
    return {
      name,
      schemaVersion: parseSchemaVersion(name),
      sql,
      checksum: computeSqlChecksum(sql),
    };
  });
}

async function hasColumn(client: PoolClient, tableName: string, columnName: string): Promise<boolean> {
  const res = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = $1
         AND column_name = $2
     ) AS exists`,
    [tableName, columnName],
  );
  return res.rows[0]?.exists === true;
}

async function hasTable(client: PoolClient, tableName: string): Promise<boolean> {
  const res = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM information_schema.tables
       WHERE table_schema = current_schema()
         AND table_name = $1
     ) AS exists`,
    [tableName],
  );
  return res.rows[0]?.exists === true;
}

function toIsoString(val: Date | string): string {
  if (val instanceof Date) return val.toISOString();
  return new Date(val).toISOString();
}

export async function runMigrations(): Promise<string[]> {
  const migrationFiles = loadMigrationFiles();
  const filesByName = new Map<string, MigrationFile>(migrationFiles.map((f) => [f.name, f]));

  const client = await pool.connect();
  const applied: string[] = [];
  let lockAcquired = false;

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_ID]);
    lockAcquired = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    let hasExtendedColumns = await hasColumn(client, 'schema_migrations', 'checksum');
    let hasSystemMetadataTable = await hasTable(client, 'system_metadata');

    const existingRes = hasExtendedColumns
      ? await client.query<ExistingMigrationRow>(
          'SELECT name, schema_version, app_version, checksum FROM schema_migrations',
        )
      : await client.query<ExistingMigrationRow>('SELECT name FROM schema_migrations');

    const existingMap = new Map<string, ExistingMigrationRow>();
    for (const row of existingRes.rows) {
      existingMap.set(row.name, row);
      if (hasExtendedColumns && row.checksum) {
        const diskFile = filesByName.get(row.name);
        if (!diskFile) {
          throw new Error(
            `Applied migration "${row.name}" is missing from disk. Refusing to continue.`,
          );
        }
        if (row.checksum !== diskFile.checksum) {
          throw new Error(
            `Checksum mismatch for applied migration "${row.name}" (db=${row.checksum.slice(0, 12)}, disk=${diskFile.checksum.slice(0, 12)}). Refusing to continue.`,
          );
        }
      }
    }

    for (const file of migrationFiles) {
      if (existingMap.has(file.name)) {
        continue;
      }

      await client.query('BEGIN');
      try {
        await client.query(file.sql);

        if (!hasExtendedColumns) {
          hasExtendedColumns = await hasColumn(client, 'schema_migrations', 'checksum');
        }
        if (!hasSystemMetadataTable) {
          hasSystemMetadataTable = await hasTable(client, 'system_metadata');
        }

        if (hasExtendedColumns) {
          await client.query(
            `INSERT INTO schema_migrations (name, schema_version, app_version, checksum)
             VALUES ($1, $2, $3, $4)`,
            [file.name, file.schemaVersion, APP_VERSION, file.checksum],
          );
        } else {
          await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file.name]);
        }

        if (hasSystemMetadataTable) {
          await client.query(
            `INSERT INTO system_metadata (id, schema_version, app_version, updated_at)
             VALUES (1, $1, $2, now())
             ON CONFLICT (id) DO UPDATE SET
               schema_version = GREATEST(system_metadata.schema_version, EXCLUDED.schema_version),
               app_version = EXCLUDED.app_version,
               updated_at = now()`,
            [file.schemaVersion, APP_VERSION],
          );
        }

        await client.query('COMMIT');
        applied.push(file.name);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      }
    }

    if (!hasExtendedColumns) {
      hasExtendedColumns = await hasColumn(client, 'schema_migrations', 'checksum');
    }
    if (!hasSystemMetadataTable) {
      hasSystemMetadataTable = await hasTable(client, 'system_metadata');
    }

    if (hasExtendedColumns) {
      const legacyRes = await client.query<{ name: string }>(
        'SELECT name FROM schema_migrations WHERE checksum IS NULL',
      );
      if (legacyRes.rows.length > 0) {
        await client.query('BEGIN');
        try {
          for (const row of legacyRes.rows) {
            const diskFile = filesByName.get(row.name);
            if (!diskFile) {
              continue;
            }
            await client.query(
              `UPDATE schema_migrations
               SET schema_version = COALESCE(schema_version, $2),
                   app_version = COALESCE(app_version, $3),
                   checksum = $4
               WHERE name = $1`,
              [row.name, diskFile.schemaVersion, APP_VERSION, diskFile.checksum],
            );
          }
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        }
      }
    }

    let dbSchemaVersion = 0;
    if (hasExtendedColumns) {
      const versionRes = await client.query<{ max_version: number | null }>(
        'SELECT MAX(schema_version)::int AS max_version FROM schema_migrations',
      );
      dbSchemaVersion = versionRes.rows[0]?.max_version ?? 0;
    } else {
      const namesRes = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
      for (const row of namesRes.rows) {
        const diskFile = filesByName.get(row.name);
        if (diskFile && diskFile.schemaVersion > dbSchemaVersion) {
          dbSchemaVersion = diskFile.schemaVersion;
        }
      }
    }

    if (dbSchemaVersion > REQUIRED_SCHEMA_VERSION) {
      throw new Error(
        `Database schema version (${dbSchemaVersion}) is newer than required schema version (${REQUIRED_SCHEMA_VERSION}) for app ${APP_VERSION}. Refusing to boot older app against newer schema.`,
      );
    }

    if (hasSystemMetadataTable) {
      await client.query(
        `INSERT INTO system_metadata (id, schema_version, app_version, updated_at)
         VALUES (1, $1, $2, now())
         ON CONFLICT (id) DO UPDATE SET
           schema_version = EXCLUDED.schema_version,
           app_version = EXCLUDED.app_version,
           updated_at = now()`,
        [dbSchemaVersion, APP_VERSION],
      );
    }
  } finally {
    if (lockAcquired) {
      await client
        .query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_ID])
        .catch(() => undefined);
    }
    client.release();
  }

  return applied;
}

export async function getSystemMetadata(): Promise<SystemMetadataSnapshot> {
  const [metaRes, migrationsRes] = await Promise.all([
    query<{
      schema_version: number;
      app_version: string;
      encryption_key_id: string;
      encryption_key_fingerprint: string;
    }>(
      `SELECT schema_version, app_version, encryption_key_id, encryption_key_fingerprint
       FROM system_metadata
       WHERE id = 1
       LIMIT 1`,
    ),
    query<{
      name: string;
      schema_version: number | null;
      app_version: string | null;
      applied_at: Date | string;
    }>(
      `SELECT name, schema_version, app_version, applied_at
       FROM schema_migrations
       ORDER BY schema_version ASC NULLS LAST, name ASC`,
    ),
  ]);

  const meta = metaRes.rows[0];
  return {
    schemaVersion: Number(meta?.schema_version ?? 0),
    appVersion: meta?.app_version ?? APP_VERSION,
    encryptionKeyId: meta?.encryption_key_id ?? 'v1',
    encryptionKeyFingerprint: meta?.encryption_key_fingerprint ?? '',
    migrations: migrationsRes.rows.map((row) => ({
      name: row.name,
      schemaVersion: row.schema_version !== null ? Number(row.schema_version) : null,
      appVersion: row.app_version,
      appliedAt: toIsoString(row.applied_at),
    })),
  };
}

const isDirectExecution =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  runMigrations()
    .then((applied) => {
      if (applied.length === 0) {
        console.log('[db:migrate] No new migrations to apply.');
      } else {
        console.log(`[db:migrate] Applied ${applied.length} migration(s): ${applied.join(', ')}`);
      }
      return closePool();
    })
    .catch(async (err: unknown) => {
      console.error('[db:migrate] Migration failed:', err instanceof Error ? err.message : err);
      await closePool().catch(() => undefined);
      process.exit(1);
    });
}
