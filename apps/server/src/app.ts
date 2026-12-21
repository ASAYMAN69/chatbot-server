import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { config } from './config.js';
import { adminRoutes } from './routes/admin.js';
import { gatewayRoutes } from './routes/gateway.js';
import { healthRoutes } from './routes/health.js';
import { keyPortalRoutes } from './routes/key-portal.js';
import { registerStaticAndSpa } from './static.js';

export interface BuildAppOptions {
  upstreamBaseUrl?: string;
  upstreamApiKey?: string;
  upstreamAnthropicVersion?: string;
  logger?: boolean;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const loggerConfig =
    options.logger !== undefined
      ? options.logger
      : config.nodeEnv === 'test'
        ? false
        : config.nodeEnv === 'production'
          ? { level: 'warn' }
          : { level: 'info' };

  const app = Fastify({
    logger: loggerConfig,
    bodyLimit: config.bodyLimitBytes,
    trustProxy: true,
  });

  await app.register(cookie, {
    secret: config.sessionSecret,
  });

  const upstreamBaseUrl = options.upstreamBaseUrl ?? config.upstreamBaseUrl;
  const upstreamApiKey = options.upstreamApiKey ?? config.upstreamApiKey;
  const upstreamAnthropicVersion =
    options.upstreamAnthropicVersion ?? config.upstreamAnthropicVersion;

  await app.register(healthRoutes, {
    upstreamBaseUrl,
    upstreamApiKey,
    upstreamAnthropicVersion,
  });

  await app.register(gatewayRoutes, {
    upstreamBaseUrl,
    upstreamApiKey,
    upstreamAnthropicVersion,
  });

  await app.register(keyPortalRoutes);

  await app.register(adminRoutes);

  await registerStaticAndSpa(app);

  return app;
}
