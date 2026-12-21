import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
    if (fs.existsSync(dir) && fs.existsSync(path.join(dir, 'index.html'))) {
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
    pathname === '/v1' ||
    pathname.startsWith('/v1/')
  );
}

export async function registerStaticAndSpa(app: FastifyInstance): Promise<void> {
  const webDistDir = resolveWebDistDir();

  if (webDistDir) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });
  }

  app.setNotFoundHandler(async (req, reply) => {
    if (isApiPath(req.url)) {
      return reply.code(404).send({ error: 'Not Found' });
    }

    if (webDistDir && req.method === 'GET') {
      return reply.sendFile('index.html');
    }

    return reply.code(404).send({ error: 'Not Found' });
  });
}
