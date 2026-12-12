import type { PoolClient } from 'pg';

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Creates (or refreshes) the role the services run as: it can read and write rows and use sequences, and nothing
 * else. No CREATE, no ALTER/DROP (it does not own the tables), no TRUNCATE. A stolen service credential therefore cannot
 * reshape or wipe the schema; migrations run as the owner, in the one-shot `migrate` step.
 *
 * Safe to run on every deploy: the role's password is reset, grants are re-applied, and ALTER DEFAULT PRIVILEGES makes
 * tables that later migrations create readable and writable too. Must be run by the role that owns the tables.
 */
export async function provisionRuntimeRole(client: PoolClient, name: string, password: string): Promise<void> {
  if (!ROLE_NAME.test(name)) throw new Error(`Invalid database role name: ${name}`);
  if (password.length < 16) throw new Error('The runtime database password must be at least 16 characters');

  // Identifiers cannot be bound parameters, so the name is checked above and quoted here; the password is quoted by
  // Postgres itself.
  const role = (await client.query('SELECT quote_ident($1) AS v', [name])).rows[0].v as string;
  const literal = (await client.query('SELECT quote_literal($1) AS v', [password])).rows[0].v as string;
  const db = (await client.query('SELECT quote_ident(current_database()) AS v')).rows[0].v as string;
  const owner = (await client.query('SELECT quote_ident(current_user) AS v')).rows[0].v as string;

  const exists = (await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])).rowCount;
  await client.query(
    `${exists ? 'ALTER' : 'CREATE'} ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION PASSWORD ${literal}`,
  );

  await client.query(`GRANT CONNECT ON DATABASE ${db} TO ${role}`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
  await client.query(`REVOKE CREATE ON SCHEMA public FROM ${role}`);
  await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`);
  await client.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
  await client.query(`GRANT EXECUTE ON FUNCTION ensure_events_partition(DATE) TO ${role}`);
  await client.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role}`);
  await client.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${role}`);
}
