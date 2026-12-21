import { buildApp } from './app.js';
import { ensureAdminUser } from './auth/bootstrap.js';
import { verifyStaticEncryptionKey } from './auth/encryption-guard.js';
import { config } from './config.js';
import { runMigrations } from './db/migrate.js';
import { closePool } from './db/pool.js';
import { runStartupPreflight } from './startup/preflight.js';

async function main(): Promise<void> {
  let preflightLogged = false;
  try {
    try {
      await runMigrations();
      await verifyStaticEncryptionKey(config);
      await ensureAdminUser(config);
    } catch (err) {
      preflightLogged = true;
      console.error('db failed', err instanceof Error ? (err.stack ?? err.message) : err);
      console.error('shutting down');
      throw err;
    }

    try {
      await runStartupPreflight(config);
    } catch (err) {
      preflightLogged = true;
      throw err;
    }

    const app = await buildApp();

    let shuttingDown = false;
    const shutdown = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      try {
        await app.close();
        await closePool();
        process.exit(0);
      } catch (err) {
        console.error('shutdown failed', err instanceof Error ? (err.stack ?? err.message) : err);
        process.exit(1);
      }
    };

    process.on('SIGINT', () => {
      void shutdown();
    });
    process.on('SIGTERM', () => {
      void shutdown();
    });

    await app.listen({ host: config.host, port: config.port });
    console.log(`listening on http://${config.host}:${config.port}`);
  } catch (err) {
    if (!preflightLogged) {
      console.error('startup failed', err instanceof Error ? (err.stack ?? err.message) : err);
      console.error('shutting down');
    }
    await closePool().catch(() => undefined);
    process.exit(1);
  }
}

void main();
