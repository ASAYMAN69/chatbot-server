import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { ADMIN_BASE_PATH } from '@chatbot/shared';
import type { FastifyInstance } from 'fastify';
import WebSocket, { WebSocketServer } from 'ws';
import { getSession, SESSION_COOKIE_NAME } from './auth/session.js';

export const REALTIME_WS_PATH = `${ADMIN_BASE_PATH}/ws`;

export type RealtimeEventType = 'requests_updated' | 'keys_updated';

interface AliveWebSocket extends WebSocket {
  isAlive: boolean;
}

const clients = new Set<AliveWebSocket>();

function getCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return undefined;
}

function isAllowedOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || origin.length === 0) {
    return true;
  }
  const host = req.headers.host;
  if (!host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export function broadcastRealtime(type: RealtimeEventType): void {
  if (clients.size === 0) return;
  const payload = JSON.stringify({ type, at: new Date().toISOString() });
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(payload);
      } catch {
        // Ignore send errors on closing sockets; cleanup handles the rest.
      }
    }
  }
}

export function registerRealtime(app: FastifyInstance): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

  const rejectUpgrade = (socket: Duplex, status: number, message: string) => {
    try {
      socket.write(
        `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
    } catch {
      // Socket already closed.
    }
    socket.destroy();
  };

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let pathname = '';
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    if (pathname !== REALTIME_WS_PATH) {
      socket.destroy();
      return;
    }

    if (!isAllowedOrigin(req)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    const token = getCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    void getSession(token)
      .then((admin) => {
        if (socket.destroyed) return;
        if (!admin) {
          rejectUpgrade(socket, 401, 'Unauthorized');
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit('connection', ws, req);
        });
      })
      .catch(() => {
        if (!socket.destroyed) {
          rejectUpgrade(socket, 503, 'Service Unavailable');
        }
      });
  };

  app.server.on('upgrade', onUpgrade);

  wss.on('connection', (ws) => {
    const alive = ws as AliveWebSocket;
    alive.isAlive = true;
    clients.add(alive);

    alive.on('pong', () => {
      alive.isAlive = true;
    });
    alive.on('close', () => {
      clients.delete(alive);
    });
    alive.on('error', () => {
      clients.delete(alive);
    });

    try {
      alive.send(JSON.stringify({ type: 'connected', at: new Date().toISOString() }));
    } catch {
      // Client already went away.
    }
  });

  const heartbeat = setInterval(() => {
    for (const client of [...clients]) {
      if (!client.isAlive) {
        clients.delete(client);
        client.terminate();
        continue;
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch {
        clients.delete(client);
        client.terminate();
      }
    }
  }, 25_000);
  heartbeat.unref();

  app.addHook('onClose', async () => {
    clearInterval(heartbeat);
    app.server.off('upgrade', onUpgrade);
    for (const client of [...clients]) {
      try {
        client.terminate();
      } catch {
        // Ignore.
      }
    }
    clients.clear();
    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
  });
}
