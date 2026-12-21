import { buildApp } from './app.js';
import { ensureAdminUser } from './auth/bootstrap.js';
import { verifyStaticEncryptionKey } from './auth/encryption-guard.js';
import { config } from './config.js';
import { runMigrations } from './db/migrate.js';
import { closePool } from './db/pool.js';
import { formatErrorMessage, runStartupPreflight } from './startup/preflight.js';

async function main(): Promise<void> {
  const applied = await runMigrations();
  if (applied.length > 0) {
    console.log(`[startup] Applied ${applied.length} migration(s): ${applied.join(', ')}`);
  }

  await verifyStaticEncryptionKey(config);
  await ensureAdminUser(config);
  await runStartupPreflight(config);

  const app = await buildApp();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info(`Received ${signal}, shutting down gracefully...`);
    try {
      await app.close();
      await closePool();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  await app.listen({ host: config.host, port: config.port });
  app.log.info(`Server listening on http://${config.host}:${config.port}`);
}

main().catch(async (err: unknown) => {
  console.error('[startup] Fatal error:', formatErrorMessage(err));
  await closePool().catch(() => undefined);
  process.exit(1);
});
