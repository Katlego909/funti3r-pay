// Applies every pending SQL migration (services/database/migrations) to DATABASE_URL, then exits.
// The services do the same at boot; this is for running it deliberately: before a deploy, or in CI against a
// fresh database to prove the whole migration history still applies cleanly.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@funti3r/shared-utils';
import { closePostgres, getPostgres, initPostgres } from '../postgres.js';
import { provisionRuntimeRole } from './runtimeRole.js';
import { runInitialMigrations } from './schema.js';

const logger = createLogger('Migrations');

async function main(): Promise<void> {
  await initPostgres();
  const here = dirname(fileURLToPath(import.meta.url));
  await runInitialMigrations(join(here, '../../../../services/database/migrations'));

  // With APP_DB_PASSWORD set, the services run as a role that cannot change the schema (see runtimeRole.ts).
  // Grants are re-applied after every migration run, so tables a new migration created are covered at once.
  const appPassword = process.env.APP_DB_PASSWORD;
  if (appPassword) {
    const client = await (await getPostgres()).connect();
    try {
      await provisionRuntimeRole(client, process.env.APP_DB_USER || 'funti3r_app', appPassword);
      logger.info('Runtime database role provisioned');
    } finally {
      client.release();
    }
  }
  await closePostgres();
}

main().catch((error) => {
  logger.error('Migration failed', { error: String(error) });
  process.exit(1);
});
