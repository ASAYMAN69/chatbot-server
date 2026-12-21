import type { AppConfig } from '../config.js';
import { config as defaultConfig } from '../config.js';
import { query } from '../db/pool.js';
import { hashPassword, verifyPassword } from './crypto.js';

interface AdminUserRow {
  id: string;
  username: string;
  password_hash: string;
}

const PRIMARY_ADMIN_NAME = 'admin';

export async function ensureAdminUser(cfg: AppConfig = defaultConfig): Promise<{ id: string; username: string }> {
  const existing = await query<AdminUserRow>(
    'SELECT id, username, password_hash FROM admin_users WHERE username = $1 LIMIT 1',
    [PRIMARY_ADMIN_NAME],
  );

  if (existing.rowCount === 0 || !existing.rows[0]) {
    const passwordHash = await hashPassword(cfg.adminPassword);
    const inserted = await query<{ id: string; username: string }>(
      `INSERT INTO admin_users (username, password_hash)
       VALUES ($1, $2)
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, updated_at = now()
       RETURNING id, username`,
      [PRIMARY_ADMIN_NAME, passwordHash],
    );
    const row = inserted.rows[0];
    if (!row) {
      throw new Error('Failed to bootstrap admin user');
    }
    return row;
  }

  const user = existing.rows[0];
  const matches = await verifyPassword(cfg.adminPassword, user.password_hash);
  if (!matches) {
    const newHash = await hashPassword(cfg.adminPassword);
    await query('UPDATE admin_users SET password_hash = $1, updated_at = now() WHERE id = $2', [
      newHash,
      user.id,
    ]);
  }

  return { id: user.id, username: user.username };
}
