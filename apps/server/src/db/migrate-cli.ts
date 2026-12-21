import { runMigrations } from './migrate.js';
import { closePool } from './pool.js';

runMigrations()
  .then((applied) => {
    if (applied.length === 0) {
      console.log('[db:migrate] No new migrations to apply.');
    } else {
      console.log(`[db:migrate] Applied ${applied.length} migration(s): ${applied.join(', ')}`);
    }
    return closePool();
  })
  .catch(async (err: unknown) => {
    console.error('[db:migrate] Migration failed:', err instanceof Error ? err.message : err);
    await closePool().catch(() => undefined);
    process.exit(1);
  });
