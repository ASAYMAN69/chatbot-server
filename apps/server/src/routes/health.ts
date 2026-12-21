import { APP_VERSION, REQUIRED_SCHEMA_VERSION } from '@chatbot/shared';
import type { FastifyPluginAsync } from 'fastify';
import { query } from '../db/pool.js';

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/healthz', async (_req, reply) => {
    try {
      await query('SELECT 1');
      return reply.code(200).send({
        ok: true,
        db: 'connected',
        appVersion: APP_VERSION,
        schemaVersion: REQUIRED_SCHEMA_VERSION,
        uptimeSec: Math.round(process.uptime()),
      });
    } catch (err) {
      app.log.error({ err }, 'Health check database ping failed');
      return reply.code(503).send({
        ok: false,
        db: 'disconnected',
        appVersion: APP_VERSION,
        schemaVersion: REQUIRED_SCHEMA_VERSION,
        uptimeSec: Math.round(process.uptime()),
      });
    }
  });
};
