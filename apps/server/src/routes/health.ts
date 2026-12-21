import type { FastifyPluginAsync } from 'fastify';
import {
  checkDatabaseHealth,
  checkUpstreamGatewayHealth,
  formatErrorMessage,
  getCachedGatewayHealth,
  setCachedGatewayHealth,
} from '../startup/preflight.js';

export interface HealthRouteOptions {
  upstreamBaseUrl: string;
  upstreamApiKey: string;
  upstreamAnthropicVersion: string;
}

export const healthRoutes: FastifyPluginAsync<HealthRouteOptions> = async (app, opts) => {
  app.get('/healthz', async (req, reply) => {
    const queryParams = req.query as { fresh?: string } | undefined;
    const forceFresh = queryParams?.fresh === '1' || queryParams?.fresh === 'true';

    let dbStatus: 'connected' | 'disconnected' = 'disconnected';

    try {
      await checkDatabaseHealth();
      dbStatus = 'connected';
    } catch {
      // Detailed failure reasons (schema/app/encryption) stay server-side;
      // /healthz must not expose them.
    }

    let gatewayPayload:
      | {
          ok: true;
          status: number;
          modelCount: number | null;
          latencyMs: number;
          checkedAt: string;
        }
      | {
          ok: false;
          error: string;
        };

    const cached = !forceFresh ? getCachedGatewayHealth() : null;
    if (cached) {
      gatewayPayload = cached;
    } else {
      try {
        const gwResult = await checkUpstreamGatewayHealth({
          upstreamBaseUrl: opts.upstreamBaseUrl,
          upstreamApiKey: opts.upstreamApiKey,
          upstreamAnthropicVersion: opts.upstreamAnthropicVersion,
          timeoutMs: 5_000,
        });
        setCachedGatewayHealth(gwResult);
        gatewayPayload = gwResult;
      } catch (err) {
        const gwError = formatErrorMessage(err);
        gatewayPayload = { ok: false, error: gwError };
      }
    }

    const ok = dbStatus === 'connected' && gatewayPayload.ok;

    return reply.code(ok ? 200 : 503).send({
      ok,
      db: dbStatus,
      gateway: gatewayPayload,
      uptimeSec: Math.round(process.uptime()),
    });
  });
};
