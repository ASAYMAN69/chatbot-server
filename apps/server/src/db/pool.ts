import pg, { type QueryResult, type QueryResultRow } from 'pg';
import { config } from '../config.js';

const { Pool } = pg;

export const pool = new Pool({
  host: config.pgHost,
  database: config.pgDatabase,
  user: config.pgUser,
  password: config.pgPassword,
  max: config.pgPoolMax,
  idleTimeoutMillis: 15_000,
  connectionTimeoutMillis: 10_000,
  allowExitOnIdle: true,
  ssl: config.pgSslMode === 'disable' ? false : { rejectUnauthorized: true },
});

pool.on('error', (err) => {
  console.error('[db] Unexpected idle client error:', err.message);
});

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  return pool.query<T>(text, params);
}

export async function closePool(): Promise<void> {
  await pool.end();
}
