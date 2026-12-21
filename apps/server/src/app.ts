import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { config } from './config.js';
import { adminRoutes } from './routes/admin.js';
import { gatewayRoutes } from './routes/gateway.js';
import { healthRoutes } from './routes/health.js';
import { registerStaticAndSpa } from './static.js';

export interface BuildAppOptions {
  upstreamBaseUrl?: string;
  upstreamApiKey?: string;
  upstreamAnthropicVersion?: string;
  logger?: boolean;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? config.nodeEnv !== 'test',
    bodyLimit: 10 * 1024 * 1024,
    trustProxy: true,
  });

  await app.register(cookie, {
    secret: config.sessionSecret,
  });

  await app.register(healthRoutes);

  await app.register(gatewayRoutes, {
    upstreamBaseUrl: options.upstreamBaseUrl ?? config.upstreamBaseUrl,
    upstreamApiKey: options.upstreamApiKey ?? config.upstreamApiKey,
    upstreamAnthropicVersion: options.upstreamAnthropicVersion ?? config.upstreamAnthropicVersion,
  });

  await app.register(adminRoutes);

  await registerStaticAndSpa(app);

  return app;
}
