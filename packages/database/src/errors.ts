/** PostgreSQL's SQLSTATE for a violated unique index or constraint. */
const UNIQUE_VIOLATION = '23505';

/** Whether `err` is Postgres refusing a duplicate on a unique index (a lost race on an idempotency key, say). */
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === UNIQUE_VIOLATION;
}
