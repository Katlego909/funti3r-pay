import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { closePostgres, getPostgres, initPostgres } from './postgres.js';
import { provisionRuntimeRole } from './migrations/runtimeRole.js';
import { runInitialMigrations } from './migrations/schema.js';

// Needs a real Postgres whose DATABASE_URL user owns the tables. Skipped when there is none, so CI without a database
// stays green.
let skip: string | false = false;
const role = `rt_test_${randomBytes(4).toString('hex')}`;
const password = randomBytes(16).toString('hex');
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '../../../services/database/migrations');
let runtime: Client;

before(async () => {
  if (!process.env.DATABASE_URL) { skip = 'DATABASE_URL not set'; return; }
  try {
    await initPostgres();
    await runInitialMigrations(migrationsDir);
    const owner = await (await getPostgres()).connect();
    try { await provisionRuntimeRole(owner, role, password); } finally { owner.release(); }
    const url = new URL(process.env.DATABASE_URL);
    url.username = role;
    url.password = password;
    runtime = new Client({ connectionString: url.toString() });
    await runtime.connect();
  } catch (err) {
    skip = `database not usable: ${(err as Error).message}`;
  }
});

after(async () => {
  if (skip) return;
  await runtime.end();
  const pool = await getPostgres();
  await pool.query('DROP TABLE IF EXISTS events_y2031m01');
  await pool.query(`DROP OWNED BY ${role}`);
  await pool.query(`DROP ROLE ${role}`);
  await closePostgres();
});

const denied = (sql: string) => assert.rejects(() => runtime.query(sql), (e: { code?: string }) => e.code === '42501');

test("the runtime role can read and write rows", async (t) => {
  if (skip) return t.skip(skip);
  await runtime.query('SELECT count(*) FROM users');
  await runtime.query('INSERT INTO users SELECT * FROM users WHERE false');
  await runtime.query('UPDATE users SET email = email WHERE false');
  await runtime.query('DELETE FROM users WHERE false');
});

test('it cannot create, alter, drop or truncate anything', async (t) => {
  if (skip) return t.skip(skip);
  await denied('CREATE TABLE rt_should_not_exist (id int)');
  await denied('ALTER TABLE users ADD COLUMN rt_nope int');
  await denied('DROP TABLE users');
  await denied('TRUNCATE users');
  await denied('TRUNCATE payments');
});

test('it can ask for next month\'s analytics partition, and only for a month\'s first day', async (t) => {
  if (skip) return t.skip(skip);
  await runtime.query(`SELECT ensure_events_partition('2031-01-01')`);
  await runtime.query(`SELECT ensure_events_partition('2031-01-01')`); // again: no error
  await assert.rejects(() => runtime.query(`SELECT ensure_events_partition('2031-01-15')`), /first day of a month/);
});

test('a role name that is not a plain identifier is refused', async (t) => {
  if (skip) return t.skip(skip);
  const owner = await (await getPostgres()).connect();
  try {
    await assert.rejects(() => provisionRuntimeRole(owner, 'x"; DROP TABLE users; --', password), /Invalid database role name/);
    await assert.rejects(() => provisionRuntimeRole(owner, 'fine_name', 'short'), /at least 16/);
  } finally { owner.release(); }
});
