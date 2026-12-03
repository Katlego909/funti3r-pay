import { initPostgres, initRedis, runInitialMigrations } from '@funti3r/database';
import { assertInternalAuthConfigured, assertJwtConfigured, createLogger, installProcessHandlers } from '@funti3r/shared-utils';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import app from './app.js';

const logger = createLogger('UserService');
installProcessHandlers(logger);

async function start(): Promise<void> {
  try {
    await initPostgres();
    logger.info('PostgreSQL connected');
    const __dirname = dirname(fileURLToPath(import.meta.url));
    await runInitialMigrations(join(__dirname, '../../database/migrations'));
    await initRedis();
    logger.info('Redis connected');
  } catch (err) {
    logger.error('DB startup failed', { error: String(err) });
    process.exit(1);
  }

  const PORT = parseInt(process.env.USER_SERVICE_PORT || '3001', 10);
  assertInternalAuthConfigured();
  assertJwtConfigured();
  app.listen(PORT, '0.0.0.0', () => {
    logger.info(`User Service running on port ${PORT}`);
  });
}

start();
