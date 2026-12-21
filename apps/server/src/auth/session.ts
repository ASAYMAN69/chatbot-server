import type { AdminUser } from '@chatbot/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { generateSessionToken, sha256Hex } from './crypto.js';

declare module 'fastify' {
  interface FastifyRequest {
    admin?: AdminUser;
  }
}

export const SESSION_COOKIE_NAME = 'cg_admin_session';
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 7; // 7 days
const PRUNE_INTERVAL_MS = 15 * 60 * 1000;
const MAX_CACHED_SESSIONS = 2000;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface CachedSession {
  adminId: string;
  username: string;
  expiresAt: number;
}

const sessionCache = new Map<string, CachedSession>();

const pruneTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of sessionCache) {
    if (entry.expiresAt <= now) {
      sessionCache.delete(key);
    }
  }
}, PRUNE_INTERVAL_MS);
pruneTimer.unref();

function setCachedSession(tokenHash: string, entry: CachedSession): void {
  if (sessionCache.size >= MAX_CACHED_SESSIONS && !sessionCache.has(tokenHash)) {
    const oldestKey = sessionCache.keys().next().value;
    if (oldestKey !== undefined) {
      sessionCache.delete(oldestKey);
    }
  }
  sessionCache.set(tokenHash, entry);
}

export function clearSessionCache(): void {
  sessionCache.clear();
}

export async function createSession(
  admin: AdminUser,
  reply: FastifyReply,
  req: FastifyRequest,
): Promise<string> {
  const rawToken = generateSessionToken();
  const tokenHash = sha256Hex(rawToken);
  const expiresAtMs = Date.now() + SESSION_MAX_AGE_SEC * 1000;
  const expiresAt = new Date(expiresAtMs);

  const ipAddress = req.ip ?? null;
  const userAgentHeader = req.headers['user-agent'];
  const userAgent = typeof userAgentHeader === 'string' ? userAgentHeader.slice(0, 500) : null;

  await query(
    `INSERT INTO admin_sessions (token_hash, admin_id, expires_at, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5)`,
    [tokenHash, admin.id, expiresAt.toISOString(), ipAddress, userAgent],
  );

  setCachedSession(tokenHash, {
    adminId: admin.id,
    username: admin.username,
    expiresAt: expiresAtMs,
  });

  reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    secure: config.nodeEnv === 'production',
    maxAge: SESSION_MAX_AGE_SEC,
  });

  return rawToken;
}

interface SessionJoinRow {
  admin_id: string;
  username: string;
  expires_at: Date | string;
}

export async function getSession(rawToken: string | undefined): Promise<AdminUser | null> {
  if (!rawToken || rawToken.length < 16) {
    return null;
  }

  const tokenHash = sha256Hex(rawToken);
  const now = Date.now();
  const cached = sessionCache.get(tokenHash);
  if (cached) {
    if (cached.expiresAt > now) {
      return { id: cached.adminId, username: cached.username };
    }
    sessionCache.delete(tokenHash);
  }

  const res = await query<SessionJoinRow>(
    `SELECT s.admin_id, u.username, s.expires_at
     FROM admin_sessions s
     INNER JOIN admin_users u ON u.id = s.admin_id
     WHERE s.token_hash = $1 AND s.expires_at > now()
     LIMIT 1`,
    [tokenHash],
  );

  const row = res.rows[0];
  if (!row) {
    return null;
  }

  const expiresAtMs =
    row.expires_at instanceof Date ? row.expires_at.getTime() : new Date(row.expires_at).getTime();

  setCachedSession(tokenHash, {
    adminId: row.admin_id,
    username: row.username,
    expiresAt: expiresAtMs,
  });

  return { id: row.admin_id, username: row.username };
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (rawToken) {
    const tokenHash = sha256Hex(rawToken);
    sessionCache.delete(tokenHash);
    await query('DELETE FROM admin_sessions WHERE token_hash = $1', [tokenHash]).catch(() => undefined);
  }

  reply.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    secure: config.nodeEnv === 'production',
  });
}

export async function adminAuthGuard(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (MUTATING_METHODS.has(req.method.toUpperCase())) {
    const originHeader = req.headers.origin;
    const hostHeader = req.headers.host;
    if (typeof originHeader === 'string' && originHeader.length > 0) {
      let originHost: string;
      try {
        originHost = new URL(originHeader).host;
      } catch {
        reply.code(403).send({ error: 'Forbidden: invalid origin header' });
        return;
      }
      if (!hostHeader || originHost.toLowerCase() !== hostHeader.toLowerCase()) {
        reply.code(403).send({ error: 'Forbidden: cross-origin request rejected' });
        return;
      }
    }
  }

  const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
  const admin = await getSession(rawToken);
  if (!admin) {
    reply.code(401).send({ error: 'Unauthorized' });
    return;
  }

  req.admin = admin;
}
