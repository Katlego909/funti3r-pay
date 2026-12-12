import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { getPostgres } from '../postgres.js';
import { createLogger } from '@funti3r/shared-utils';

const logger = createLogger('Database:Migrations');

// Arbitrary fixed key: serializes migration application across services that
// each independently call runInitialMigrations() at boot. Without it, two
// services booting concurrently against a fresh DB can both see a file as
// unapplied and race to run non-idempotent DDL (001_clean_schema.sql has no
// IF NOT EXISTS) — the loser crashes, and since its failed run never reaches
// the _migrations insert, it keeps crashing on every restart.
const MIGRATION_LOCK_KEY = 847_291_003;

export async function runInitialMigrations(migrationsDir?: string): Promise<void> {
  if (!migrationsDir) {
    logger.info('No migrations directory provided — skipping migrations');
    return;
  }

  // Services that run as the no-DDL runtime role (MIGRATIONS_EXTERNAL=true) never apply migrations: the one-shot
  // `migrate` step did, as the owner. They only check it finished, so a service never starts on an old schema.
  if (process.env.MIGRATIONS_EXTERNAL === 'true') {
    await assertMigrationsApplied(migrationsDir);
    return;
  }

  const pool = await getPostgres();
  const client = await pool.connect();

  // A migration that has to skip a change (data in the way) says so with RAISE WARNING; without this nobody would
  // ever see it. Plain NOTICEs ("index does not exist, skipping") are left out.
  let currentFile: string | undefined;
  const onNotice = (msg: { severity?: string; message?: string }): void => {
    if (msg.severity === 'WARNING') logger.warn('Migration warning', { file: currentFile, message: msg.message });
  };
  client.on('notice', onNotice);

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS _migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const applied = new Set(
      (await client.query('SELECT filename FROM _migrations')).rows.map(
        (r: { filename: string }) => r.filename,
      ),
    );

    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      if (applied.has(file)) {
        logger.info('Migration already applied, skipping', { file });
        continue;
      }
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      currentFile = file;
      logger.info('Applying migration', { file });

      // The SQL and its _migrations record must land atomically — otherwise
      // a crash between the two makes the file re-run on next boot and fail
      // against non-idempotent DDL.
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO _migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      logger.info('Migration applied', { file });
    }
  } finally {
    client.off('notice', onNotice);
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    client.release();
  }
}

async function assertMigrationsApplied(migrationsDir: string): Promise<void> {
  const applied = new Set(
    (await (await getPostgres()).query('SELECT filename FROM _migrations')).rows.map((r: { filename: string }) => r.filename),
  );
  const pending = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql') && !applied.has(f)).sort();
  if (pending.length > 0) {
    throw new Error(`Migrations are applied by the migrate step (MIGRATIONS_EXTERNAL=true) but ${pending.length} are pending: ${pending.join(', ')}`);
  }
  logger.info('Schema is up to date (migrations are applied by the migrate step)');
}
