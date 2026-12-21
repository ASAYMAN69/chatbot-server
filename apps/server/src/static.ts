import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import { ADMIN_API_PREFIX, ADMIN_BASE_PATH } from '@chatbot/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { getSession, SESSION_COOKIE_NAME } from './auth/session.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PAGE_ROUTES: Array<{ route: string; file: string; auth: boolean }> = [
  { route: `${ADMIN_BASE_PATH}/overview`, file: 'overview.html', auth: true },
  { route: `${ADMIN_BASE_PATH}/keys`, file: 'keys.html', auth: true },
  { route: `${ADMIN_BASE_PATH}/logs`, file: 'logs.html', auth: true },
  { route: `${ADMIN_BASE_PATH}/settings`, file: 'settings.html', auth: true },
  { route: `${ADMIN_BASE_PATH}/login`, file: 'login.html', auth: false },
];

function resolveWebDistDir(): string | null {
  const candidates = [
    path.resolve(__dirname, 'public'),
    path.resolve(process.cwd(), 'dist/standalone/public'),
    path.resolve(__dirname, '../../web/dist'),
    path.resolve(__dirname, '../../../apps/web/dist'),
    path.resolve(process.cwd(), 'apps/web/dist'),
    path.resolve(process.cwd(), '../web/dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.existsSync(path.join(dir, 'overview.html'))) {
      return dir;
    }
  }
  return null;
}

function isApiPath(urlPath: string): boolean {
  const pathname = urlPath.split('?')[0] ?? urlPath;
  return (
    pathname === '/healthz' ||
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === ADMIN_API_PREFIX ||
    pathname.startsWith(`${ADMIN_API_PREFIX}/`) ||
    pathname === '/v1' ||
    pathname.startsWith('/v1/')
  );
}

export async function registerStaticAndPages(app: FastifyInstance): Promise<void> {
  const webDistDir = resolveWebDistDir();

  if (webDistDir) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });
  }

  const sendPage = (reply: FastifyReply, file: string) => {
    if (!webDistDir) {
      return reply.code(404).send({ error: 'Not Found' });
    }
    return reply.type('text/html; charset=utf-8').sendFile(file);
  };

  for (const page of PAGE_ROUTES) {
    app.get(page.route, async (req, reply) => {
      const admin = await getSession(req.cookies?.[SESSION_COOKIE_NAME]).catch(() => null);

      if (!page.auth) {
        if (admin) {
          return reply.redirect(`${ADMIN_BASE_PATH}/overview`);
        }
        return sendPage(reply, page.file);
      }

      if (!admin) {
        return reply.redirect(`${ADMIN_BASE_PATH}/login?next=${encodeURIComponent(req.url)}`);
      }
      return sendPage(reply, page.file);
    });
  }

  app.setNotFoundHandler(async (req, reply) => {
    if (isApiPath(req.url)) {
      return reply.code(404).send({ error: 'Not Found' });
    }

    if (req.method === 'GET') {
      return reply
        .code(404)
        .type('text/html; charset=utf-8')
        .send(
          '<!doctype html><html><head><title>Not Found</title></head><body><h1>404 Not Found</h1></body></html>',
        );
    }

    return reply.code(404).send({ error: 'Not Found' });
  });
}
