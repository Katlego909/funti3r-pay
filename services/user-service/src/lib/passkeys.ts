/** A passkey id as the browser sends it (base64url); the database keeps it as base64. */
export function toBase64Url(stored: string): string {
  return Buffer.from(stored, 'base64').toString('base64url');
}

/** The stored passkey the browser answered with, or undefined when it is none of the account's. */
export function findCredential<T extends { credential_id: string }>(rows: T[], presentedId: unknown): T | undefined {
  if (typeof presentedId !== 'string') return undefined;
  return rows.find((r) => toBase64Url(r.credential_id) === presentedId);
}

/** The name a user gives a passkey ("Work laptop"): trimmed, one line, at most 60 characters; empty means none. */
export function cleanLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const label = raw.replace(/\s+/g, ' ').trim().slice(0, 60);
  return label || null;
}
