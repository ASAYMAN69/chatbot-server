import { query } from '../db/pool.js';
import type { AuthenticatedApiKey } from './key-auth.js';

const WINDOW_MS = 60_000;
const PRUNE_INTERVAL_MS = 60_000;

const rpmBuckets = new Map<string, number[]>();

const pruneTimer = setInterval(() => {
  const cutoff = Date.now() - WINDOW_MS;
  for (const [keyId, timestamps] of rpmBuckets) {
    const active = timestamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      rpmBuckets.delete(keyId);
    } else {
      rpmBuckets.set(keyId, active);
    }
  }
}, PRUNE_INTERVAL_MS);
pruneTimer.unref();

export function invalidateRateLimitBucket(apiKeyId: string): void {
  rpmBuckets.delete(apiKeyId);
}

export type RateLimitResult =
  | { allowed: true }
  | { allowed: false; message: string; retryAfterSec: number };

interface DailyUsageRow {
  requests: string | number;
  tokens: string | number;
}

interface MonthlyUsageRow {
  tokens: string | number;
}

function secondsUntilNextUtcDay(now: Date): number {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return Math.max(1, Math.ceil((next.getTime() - now.getTime()) / 1000));
}

function secondsUntilNextUtcMonth(now: Date): number {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return Math.max(1, Math.ceil((next.getTime() - now.getTime()) / 1000));
}

export async function checkRateLimitsAndQuotas(key: AuthenticatedApiKey): Promise<RateLimitResult> {
  const nowMs = Date.now();
  const nowDate = new Date(nowMs);
  const cutoff = nowMs - WINDOW_MS;

  // 1. Sliding-window RPM check
  if (key.rpmLimit !== null && key.rpmLimit > 0) {
    const existing = rpmBuckets.get(key.id) ?? [];
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length >= key.rpmLimit) {
      const oldest = recent[0] ?? nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + WINDOW_MS - nowMs) / 1000));
      rpmBuckets.set(key.id, recent);
      return {
        allowed: false,
        message: `Rate limit exceeded: maximum ${key.rpmLimit} requests per minute.`,
        retryAfterSec,
      };
    }
    rpmBuckets.set(key.id, recent);
  }

  // 2. Daily request / token quotas
  if (
    (key.dailyRequestLimit !== null && key.dailyRequestLimit > 0) ||
    (key.dailyTokenLimit !== null && key.dailyTokenLimit > 0)
  ) {
    const dailyRes = await query<DailyUsageRow>(
      `SELECT COUNT(*)::int AS requests,
              COALESCE(SUM(total_tokens), 0)::bigint AS tokens
       FROM api_requests
       WHERE api_key_id = $1
         AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
      [key.id],
    );
    const dailyRow = dailyRes.rows[0];
    const dailyRequests = Number(dailyRow?.requests ?? 0);
    const dailyTokens = Number(dailyRow?.tokens ?? 0);

    if (key.dailyRequestLimit !== null && dailyRequests >= key.dailyRequestLimit) {
      return {
        allowed: false,
        message: `Daily request quota exceeded (${key.dailyRequestLimit} requests/day).`,
        retryAfterSec: secondsUntilNextUtcDay(nowDate),
      };
    }
    if (key.dailyTokenLimit !== null && dailyTokens >= key.dailyTokenLimit) {
      return {
        allowed: false,
        message: `Daily token quota exceeded (${key.dailyTokenLimit} tokens/day).`,
        retryAfterSec: secondsUntilNextUtcDay(nowDate),
      };
    }
  }

  // 3. Monthly token quota
  if (key.monthlyTokenLimit !== null && key.monthlyTokenLimit > 0) {
    const monthlyRes = await query<MonthlyUsageRow>(
      `SELECT COALESCE(SUM(total_tokens), 0)::bigint AS tokens
       FROM api_requests
       WHERE api_key_id = $1
         AND created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
      [key.id],
    );
    const monthlyTokens = Number(monthlyRes.rows[0]?.tokens ?? 0);

    if (monthlyTokens >= key.monthlyTokenLimit) {
      return {
        allowed: false,
        message: `Monthly token quota exceeded (${key.monthlyTokenLimit} tokens/month).`,
        retryAfterSec: secondsUntilNextUtcMonth(nowDate),
      };
    }
  }

  // Consume RPM slot only after all checks pass
  if (key.rpmLimit !== null && key.rpmLimit > 0) {
    const recent = (rpmBuckets.get(key.id) ?? []).filter((ts) => ts > cutoff);
    recent.push(nowMs);
    rpmBuckets.set(key.id, recent);
  }

  return { allowed: true };
}
