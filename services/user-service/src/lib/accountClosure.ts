/**
 * Self-service account closure (POPIA / NDPA / Kenya DPA right to erasure), balanced against AML record-keeping.
 *
 * Closing wipes what identifies the person: name, phone, email, KYC submission, passkeys,
 * notifications and pending invites. It destroys the custodial Stellar key. The records the law requires us to keep
 * stay: payments, escrows, cash-outs, KYC decisions and sanctions results, now tied to an anonymous user row.
 *
 * Because the key is destroyed, closing is refused while anything could still be lost: money in the wallet, open
 * escrows, unsettled payments or cash-outs, active payroll (payment-service decides those), or a company the user owns
 * that still has other members (ownership cannot be transferred yet).
 */
import type { Rows } from '@funti3r/database';


type Query = (sql: string, params?: unknown[]) => Promise<Rows>;

export interface ClosureDeps {
  query: Query;
  /** Runs `fn` in one database transaction. */
  transaction: <T>(fn: (client: { query: Query }) => Promise<T>) => Promise<T>;
  /** payment-service's blockers for this user (GET /wallets/me/closure-check). Throws if it cannot answer. */
  paymentBlockers: () => Promise<string[]>;
}

export async function closureBlockers(userId: string, deps: ClosureDeps): Promise<string[]> {
  const members = await deps.query(
    `SELECT COUNT(*) AS n FROM enterprise_members other
       JOIN enterprise_members me ON me.enterprise_id = other.enterprise_id
      WHERE me.user_id = $1 AND me.status = 'active' AND me.company_role = 'owner'
        AND other.status = 'active' AND other.user_id <> $1`,
    [userId],
  );
  const others = Number(members.rows[0]?.n ?? 0);
  const blockers = others > 0
    ? [`Your company has ${others} other member(s). Remove them first; ownership cannot be transferred yet.`]
    : [];
  return [...blockers, ...(await deps.paymentBlockers())];
}

export type CloseResult = { closed: true } | { closed: false; blockers: string[] };

export async function closeAccount(
  userId: string,
  actorRole: string,
  requestId: string | undefined,
  deps: ClosureDeps,
): Promise<CloseResult> {
  // Everything happens under one lock on the user's row, checks included. payment-service records a payout to a user
  // under a share lock on that same row (and only while it is not closed), so a payout either committed before this
  // lock was granted, and the check below sees it, or waits for the commit and is refused. Holding the lock across the
  // payment-service answer (which reads Horizon) is the price; only this user's own close request ever takes it.
  return deps.transaction(async (client): Promise<CloseResult> => {
    const user = (await client.query('SELECT email, status FROM users WHERE id = $1 FOR UPDATE', [userId])).rows[0];
    if (!user || user.status === 'closed') return { closed: true };

    const blockers = await closureBlockers(userId, { ...deps, query: client.query });
    if (blockers.length > 0) return { closed: false, blockers };

    const email: string = user.email;

    await client.query(
      `UPDATE users
          SET status = 'closed', email = 'closed-' || id || '@closed.invalid',
              first_name = NULL, last_name = NULL, phone = NULL, stellar_secret_key = NULL, updated_at = NOW()
        WHERE id = $1`,
      [userId],
    );
    await client.query('DELETE FROM user_credentials WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM notifications WHERE user_id = $1', [userId]);
    await client.query(`UPDATE kyc_records SET data = NULL, updated_at = NOW() WHERE user_id = $1`, [userId]);
    await client.query(
      `UPDATE wallets SET encrypted_secret = NULL, encryption_iv = NULL, encryption_tag = NULL, encryption_salt = NULL,
              verification_challenge = NULL, verification_signature = NULL, updated_at = NOW()
        WHERE user_id = $1`,
      [userId],
    );
    await client.query(`UPDATE enterprise_workers SET status = 'removed' WHERE worker_id = $1`, [userId]);
    await client.query(`UPDATE enterprise_members SET status = 'removed', updated_at = NOW() WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM worker_invites WHERE LOWER(email) = LOWER($1) AND status = 'pending'`, [email]);
    await client.query(`DELETE FROM enterprise_member_invites WHERE LOWER(email) = LOWER($1) AND status = 'pending'`, [email]);
    await client.query(
      `INSERT INTO audit_events (actor_id, actor_role, action, entity_type, entity_id, detail, request_id)
       VALUES ($1::uuid, $2, 'account_closed', 'user', $1::text, NULL, $3)`,
      [userId, actorRole, requestId ?? null],
    );
    return { closed: true };
  });
}
