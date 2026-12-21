import {
  KeyUsageQuerySchema,
  KeyUsageRequestsQuerySchema,
  type KeyAccountInfo,
  type KeyUsageByModel,
  type KeyUsageDailyPoint,
  type KeyUsageReport,
  type KeyUsageRequestItem,
  type PaginatedResponse,
} from '@chatbot/shared';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { query } from '../db/pool.js';
import {
  anthropicError,
  extractRawApiKey,
  resolveApiKey,
  type AuthenticatedApiKey,
} from '../gateway/key-auth.js';
import { resolveEffectivePricing } from '../gateway/pricing.js';
import { buildGatewayCorsHeaders } from '../gateway/proxy.js';

function getHeaderString(req: FastifyRequest, name: string): string | undefined {
  const val = req.headers[name];
  if (typeof val === 'string' && val.trim().length > 0) {
    return val.trim();
  }
  return undefined;
}

function toIsoString(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return new Date(val).toISOString();
}

function roundUsd(value: string | number | null | undefined): number {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return 0;
  return Number(num.toFixed(8));
}

async function authenticateKeyOnly(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<AuthenticatedApiKey | null> {
  const rawKey = extractRawApiKey(req);
  const resolved = await resolveApiKey(rawKey);
  if (!resolved.ok) {
    reply.code(resolved.statusCode).send(anthropicError(resolved.errorType, resolved.message));
    return null;
  }
  return resolved.key;
}

export const keyPortalRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('onRequest', async (req, reply) => {
    const origin = getHeaderString(req, 'origin');
    const cors = buildGatewayCorsHeaders(origin);
    for (const [k, v] of Object.entries(cors)) {
      reply.header(k, v);
    }
    if (req.method === 'OPTIONS') {
      return reply.code(204).send();
    }
  });

  app.get('/v1/me', async (req, reply) => {
    const apiKey = await authenticateKeyOnly(req, reply);
    if (!apiKey) return;

    const [keyRes, usageRes, pricing] = await Promise.all([
      query<{
        key_prefix: string;
        created_at: Date | string;
        last_used_at: Date | string | null;
      }>(
        `SELECT key_prefix, created_at, last_used_at
         FROM api_keys
         WHERE id = $1
         LIMIT 1`,
        [apiKey.id],
      ),
      query<{
        requests_today: string | number;
        tokens_today: string | number;
        cost_today_usd: string | number;
        tokens_this_month: string | number;
        cost_this_month_usd: string | number;
      }>(
        `SELECT
           COUNT(*) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('day', now() AT TIME ZONE 'UTC')
           )::int AS requests_today,
           COALESCE(SUM(total_tokens) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('day', now() AT TIME ZONE 'UTC')
           ), 0)::bigint AS tokens_today,
           COALESCE(SUM(total_cost_usd) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('day', now() AT TIME ZONE 'UTC')
           ), 0)::float8 AS cost_today_usd,
           COALESCE(SUM(total_tokens) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('month', now() AT TIME ZONE 'UTC')
           ), 0)::bigint AS tokens_this_month,
           COALESCE(SUM(total_cost_usd) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('month', now() AT TIME ZONE 'UTC')
           ), 0)::float8 AS cost_this_month_usd
         FROM api_requests
         WHERE api_key_id = $1`,
        [apiKey.id],
      ),
      resolveEffectivePricing(apiKey),
    ]);

    const keyRow = keyRes.rows[0];
    if (!keyRow) {
      return reply
        .code(401)
        .send(anthropicError('authentication_error', 'Invalid or revoked API key.'));
    }

    const usageRow = usageRes.rows[0];
    const requestsToday = Number(usageRow?.requests_today ?? 0);
    const tokensToday = Number(usageRow?.tokens_today ?? 0);
    const costTodayUsd = roundUsd(usageRow?.cost_today_usd);
    const tokensThisMonth = Number(usageRow?.tokens_this_month ?? 0);
    const costThisMonthUsd = roundUsd(usageRow?.cost_this_month_usd);

    const accountInfo: KeyAccountInfo = {
      key: {
        id: apiKey.id,
        name: apiKey.name,
        customerName: apiKey.customerName,
        keyPrefix: keyRow.key_prefix,
        status: apiKey.status,
        defaultModel: apiKey.defaultModel,
        allowedModels: apiKey.allowedModels,
        createdAt: toIsoString(keyRow.created_at) ?? new Date(0).toISOString(),
        lastUsedAt: toIsoString(keyRow.last_used_at),
      },
      limits: {
        rpmLimit: apiKey.rpmLimit,
        dailyRequestLimit: apiKey.dailyRequestLimit,
        dailyTokenLimit: apiKey.dailyTokenLimit,
        monthlyTokenLimit: apiKey.monthlyTokenLimit,
        maxTokensPerRequest: apiKey.maxTokensPerRequest,
      },
      pricing,
      currentQuota: {
        requestsToday,
        tokensToday,
        costTodayUsd,
        tokensThisMonth,
        costThisMonthUsd,
        remainingDailyRequests:
          apiKey.dailyRequestLimit !== null
            ? Math.max(0, apiKey.dailyRequestLimit - requestsToday)
            : null,
        remainingDailyTokens:
          apiKey.dailyTokenLimit !== null
            ? Math.max(0, apiKey.dailyTokenLimit - tokensToday)
            : null,
        remainingMonthlyTokens:
          apiKey.monthlyTokenLimit !== null
            ? Math.max(0, apiKey.monthlyTokenLimit - tokensThisMonth)
            : null,
      },
    };

    return reply.code(200).send(accountInfo);
  });

  app.get('/v1/usage', async (req, reply) => {
    const apiKey = await authenticateKeyOnly(req, reply);
    if (!apiKey) return;

    const parsed = KeyUsageQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      const msg = parsed.error.issues
        .map((i) => `${i.path.join('.') || 'query'}: ${i.message}`)
        .join('; ');
      return reply.code(400).send(anthropicError('invalid_request_error', msg));
    }

    const { days } = parsed.data;

    const [pricing, totalsRes, windowsRes, dailyRes, byModelRes] = await Promise.all([
      resolveEffectivePricing(apiKey),
      query<{
        total_requests: string | number;
        successful_requests: string | number;
        error_requests: string | number;
        total_input_tokens: string | number;
        total_output_tokens: string | number;
        total_tokens: string | number;
        input_cost_usd: string | number;
        output_cost_usd: string | number;
        total_cost_usd: string | number;
        avg_latency_ms: string | number | null;
      }>(
        `SELECT
           COUNT(*)::int AS total_requests,
           COUNT(*) FILTER (WHERE status_code >= 200 AND status_code < 400)::int AS successful_requests,
           COUNT(*) FILTER (WHERE status_code >= 400)::int AS error_requests,
           COALESCE(SUM(input_tokens), 0)::bigint AS total_input_tokens,
           COALESCE(SUM(output_tokens), 0)::bigint AS total_output_tokens,
           COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
           COALESCE(SUM(input_cost_usd), 0)::float8 AS input_cost_usd,
           COALESCE(SUM(output_cost_usd), 0)::float8 AS output_cost_usd,
           COALESCE(SUM(total_cost_usd), 0)::float8 AS total_cost_usd,
           COALESCE(AVG(latency_ms), 0)::float8 AS avg_latency_ms
         FROM api_requests
         WHERE api_key_id = $1
           AND (created_at AT TIME ZONE 'UTC') >= date_trunc('day', now() AT TIME ZONE 'UTC') - (($2::int - 1) * interval '1 day')`,
        [apiKey.id, days],
      ),
      query<{
        today_requests: string | number;
        today_input_tokens: string | number;
        today_output_tokens: string | number;
        today_total_tokens: string | number;
        today_cost_usd: string | number;
        month_requests: string | number;
        month_input_tokens: string | number;
        month_output_tokens: string | number;
        month_total_tokens: string | number;
        month_cost_usd: string | number;
      }>(
        `SELECT
           COUNT(*) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('day', now() AT TIME ZONE 'UTC')
           )::int AS today_requests,
           COALESCE(SUM(input_tokens) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('day', now() AT TIME ZONE 'UTC')
           ), 0)::bigint AS today_input_tokens,
           COALESCE(SUM(output_tokens) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('day', now() AT TIME ZONE 'UTC')
           ), 0)::bigint AS today_output_tokens,
           COALESCE(SUM(total_tokens) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('day', now() AT TIME ZONE 'UTC')
           ), 0)::bigint AS today_total_tokens,
           COALESCE(SUM(total_cost_usd) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('day', now() AT TIME ZONE 'UTC')
           ), 0)::float8 AS today_cost_usd,
           COUNT(*) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('month', now() AT TIME ZONE 'UTC')
           )::int AS month_requests,
           COALESCE(SUM(input_tokens) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('month', now() AT TIME ZONE 'UTC')
           ), 0)::bigint AS month_input_tokens,
           COALESCE(SUM(output_tokens) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('month', now() AT TIME ZONE 'UTC')
           ), 0)::bigint AS month_output_tokens,
           COALESCE(SUM(total_tokens) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('month', now() AT TIME ZONE 'UTC')
           ), 0)::bigint AS month_total_tokens,
           COALESCE(SUM(total_cost_usd) FILTER (
             WHERE (created_at AT TIME ZONE 'UTC') >= date_trunc('month', now() AT TIME ZONE 'UTC')
           ), 0)::float8 AS month_cost_usd
         FROM api_requests
         WHERE api_key_id = $1`,
        [apiKey.id],
      ),
      query<{
        day: string;
        requests: string | number;
        errors: string | number;
        input_tokens: string | number;
        output_tokens: string | number;
        total_tokens: string | number;
        cost_usd: string | number;
      }>(
        `WITH days AS (
           SELECT generate_series(
             date_trunc('day', now() AT TIME ZONE 'UTC') - (($2::int - 1) * interval '1 day'),
             date_trunc('day', now() AT TIME ZONE 'UTC'),
             interval '1 day'
           ) AS day_ts
         )
         SELECT
           to_char(d.day_ts, 'YYYY-MM-DD') AS day,
           COUNT(r.id)::int AS requests,
           COUNT(r.id) FILTER (WHERE r.status_code >= 400)::int AS errors,
           COALESCE(SUM(r.input_tokens), 0)::bigint AS input_tokens,
           COALESCE(SUM(r.output_tokens), 0)::bigint AS output_tokens,
           COALESCE(SUM(r.total_tokens), 0)::bigint AS total_tokens,
           COALESCE(SUM(r.total_cost_usd), 0)::float8 AS cost_usd
         FROM days d
         LEFT JOIN api_requests r
           ON r.api_key_id = $1
          AND (r.created_at AT TIME ZONE 'UTC') >= d.day_ts
          AND (r.created_at AT TIME ZONE 'UTC') < d.day_ts + interval '1 day'
         GROUP BY d.day_ts
         ORDER BY d.day_ts ASC`,
        [apiKey.id, days],
      ),
      query<{
        model: string;
        requests: string | number;
        input_tokens: string | number;
        output_tokens: string | number;
        total_tokens: string | number;
        cost_usd: string | number;
      }>(
        `SELECT
           COALESCE(NULLIF(model, ''), 'unknown') AS model,
           COUNT(*)::int AS requests,
           COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
           COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
           COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
           COALESCE(SUM(total_cost_usd), 0)::float8 AS cost_usd
         FROM api_requests
         WHERE api_key_id = $1
           AND (created_at AT TIME ZONE 'UTC') >= date_trunc('day', now() AT TIME ZONE 'UTC') - (($2::int - 1) * interval '1 day')
         GROUP BY COALESCE(NULLIF(model, ''), 'unknown')
         ORDER BY total_cost_usd DESC, requests DESC`,
        [apiKey.id, days],
      ),
    ]);

    const t = totalsRes.rows[0];
    const w = windowsRes.rows[0];

    const dailySeries: KeyUsageDailyPoint[] = dailyRes.rows.map((r) => ({
      date: r.day,
      requests: Number(r.requests ?? 0),
      errors: Number(r.errors ?? 0),
      inputTokens: Number(r.input_tokens ?? 0),
      outputTokens: Number(r.output_tokens ?? 0),
      totalTokens: Number(r.total_tokens ?? 0),
      costUsd: roundUsd(r.cost_usd),
    }));

    const byModel: KeyUsageByModel[] = byModelRes.rows.map((r) => ({
      model: r.model,
      requests: Number(r.requests ?? 0),
      inputTokens: Number(r.input_tokens ?? 0),
      outputTokens: Number(r.output_tokens ?? 0),
      totalTokens: Number(r.total_tokens ?? 0),
      costUsd: roundUsd(r.cost_usd),
    }));

    const report: KeyUsageReport = {
      periodDays: days,
      pricing,
      totals: {
        totalRequests: Number(t?.total_requests ?? 0),
        successfulRequests: Number(t?.successful_requests ?? 0),
        errorRequests: Number(t?.error_requests ?? 0),
        totalInputTokens: Number(t?.total_input_tokens ?? 0),
        totalOutputTokens: Number(t?.total_output_tokens ?? 0),
        totalTokens: Number(t?.total_tokens ?? 0),
        inputCostUsd: roundUsd(t?.input_cost_usd),
        outputCostUsd: roundUsd(t?.output_cost_usd),
        totalCostUsd: roundUsd(t?.total_cost_usd),
        avgLatencyMs: Math.round(Number(t?.avg_latency_ms ?? 0)),
      },
      today: {
        requests: Number(w?.today_requests ?? 0),
        inputTokens: Number(w?.today_input_tokens ?? 0),
        outputTokens: Number(w?.today_output_tokens ?? 0),
        totalTokens: Number(w?.today_total_tokens ?? 0),
        costUsd: roundUsd(w?.today_cost_usd),
      },
      thisMonth: {
        requests: Number(w?.month_requests ?? 0),
        inputTokens: Number(w?.month_input_tokens ?? 0),
        outputTokens: Number(w?.month_output_tokens ?? 0),
        totalTokens: Number(w?.month_total_tokens ?? 0),
        costUsd: roundUsd(w?.month_cost_usd),
      },
      dailySeries,
      byModel,
    };

    return reply.code(200).send(report);
  });

  app.get('/v1/usage/requests', async (req, reply) => {
    const apiKey = await authenticateKeyOnly(req, reply);
    if (!apiKey) return;

    const parsed = KeyUsageRequestsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      const msg = parsed.error.issues
        .map((i) => `${i.path.join('.') || 'query'}: ${i.message}`)
        .join('; ');
      return reply.code(400).send(anthropicError('invalid_request_error', msg));
    }

    const { page, pageSize } = parsed.data;
    const offset = (page - 1) * pageSize;

    const [countRes, rowsRes] = await Promise.all([
      query<{ total: string | number }>(
        'SELECT COUNT(*)::int AS total FROM api_requests WHERE api_key_id = $1',
        [apiKey.id],
      ),
      query<{
        id: string;
        model: string;
        status_code: number;
        error_message: string | null;
        input_tokens: number;
        output_tokens: number;
        total_tokens: number;
        input_cost_usd: string | number;
        output_cost_usd: string | number;
        total_cost_usd: string | number;
        latency_ms: number;
        created_at: Date | string;
      }>(
        `SELECT
           id, model, status_code, error_message,
           input_tokens, output_tokens, total_tokens,
           input_cost_usd, output_cost_usd, total_cost_usd,
           latency_ms, created_at
         FROM api_requests
         WHERE api_key_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [apiKey.id, pageSize, offset],
      ),
    ]);

    const response: PaginatedResponse<KeyUsageRequestItem> = {
      items: rowsRes.rows.map((r) => ({
        id: r.id,
        model: r.model,
        statusCode: r.status_code,
        errorMessage: r.error_message,
        inputTokens: Number(r.input_tokens ?? 0),
        outputTokens: Number(r.output_tokens ?? 0),
        totalTokens: Number(r.total_tokens ?? 0),
        inputCostUsd: roundUsd(r.input_cost_usd),
        outputCostUsd: roundUsd(r.output_cost_usd),
        totalCostUsd: roundUsd(r.total_cost_usd),
        latencyMs: Number(r.latency_ms ?? 0),
        createdAt: toIsoString(r.created_at) ?? new Date(0).toISOString(),
      })),
      total: Number(countRes.rows[0]?.total ?? 0),
      page,
      pageSize,
    };

    return reply.code(200).send(response);
  });
};
