/** Who belongs to which company, and the worker-invite links that create that membership. */

import { notify, query, transaction } from '@funti3r/database';
import { createLogger } from '@funti3r/shared-utils';
import { type CompanyInviteDeps } from './companyInvites.js';

const logger = createLogger('UserService');

/**
 * Resolves the `enterprises.id` for a user's active company membership.
 * Multi-tenancy Phase 1: populates the JWT/session `companyId` claim only —
 * not yet read by any authorization logic. Returns null for workers, admins,
 * or enterprise users who haven't created/joined a company yet.
 *
 * Never throws — a lookup failure here (transient DB error, or this node
 * momentarily ahead of migration 007) must not fail login/registration for a
 * claim nothing yet depends on; it just resolves to no company for this token.
 */
export async function resolveActiveCompanyId(userId: string): Promise<string | null> {
  try {
    const r = await query(
      `SELECT enterprise_id FROM enterprise_members WHERE user_id = $1 AND status = 'active'`,
      [userId],
    );
    return r.rows[0]?.enterprise_id ?? null;
  } catch (err) {
    logger.warn('Failed to resolve active company membership (non-critical)', { userId, error: String(err) });
    return null;
  }
}

/**
 * Links a worker to the company owned by `enterpriseUserId` (a users.id,
 * despite worker_invites/many call sites naming it "enterpriseId"), creating
 * the company's `enterprises`/`enterprise_members` owner row first if the
 * inviting enterprise hasn't saved their profile in Settings yet — an invite
 * can be sent and accepted before that happens, and the link must not be
 * silently dropped in that case.
 */
async function linkWorkerToInviter(enterpriseUserId: string, workerId: string): Promise<void> {
  let companyId: string;
  const entRes = await query(`SELECT id FROM enterprises WHERE user_id = $1`, [enterpriseUserId]);
  if (entRes.rows.length) {
    companyId = entRes.rows[0].id;
  } else {
    const ownerRow = await query(`SELECT first_name FROM users WHERE id = $1`, [enterpriseUserId]);
    const placeholderName = ownerRow.rows[0]?.first_name ? `${ownerRow.rows[0].first_name}'s Company` : 'Company';
    const created = await query(
      `INSERT INTO enterprises (user_id, company_name) VALUES ($1, $2) RETURNING id`,
      [enterpriseUserId, placeholderName],
    );
    companyId = created.rows[0].id;
    await query(
      `INSERT INTO enterprise_members (enterprise_id, user_id, company_role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`,
      [companyId, enterpriseUserId],
    );
  }

  await query(
    `INSERT INTO enterprise_workers (enterprise_id, worker_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [companyId, workerId],
  );
}

/**
 * Marks a pending, unexpired invite token as accepted and links the worker. Only the worker the invite was sent to
 * may accept it: a link that is forwarded or leaked joins nobody else to the company.
 * Returns false (no exception) if the token is invalid/expired/already used, or meant for another account —
 * callers decide whether that should block the caller's own request or not.
 */
export async function acceptWorkerInvite(token: string, workerId: string): Promise<boolean> {
  const inv = await query(
    `UPDATE worker_invites wi SET status = 'accepted'
       FROM users u
      WHERE wi.token = $1 AND wi.status = 'pending' AND wi.expires_at > NOW()
        AND u.id = $2 AND u.role = 'worker' AND lower(u.email) = lower(wi.email)
     RETURNING wi.enterprise_id`,
    [token, workerId],
  );
  if (!inv.rows.length) return false;

  const enterpriseUserId = inv.rows[0].enterprise_id;
  await linkWorkerToInviter(enterpriseUserId, workerId);

  const workerRow = await query('SELECT email FROM users WHERE id = $1', [workerId]);
  await notify({
    userId: enterpriseUserId, type: 'worker_joined', title: 'New worker joined',
    body: `${workerRow.rows[0]?.email ?? 'A worker'} accepted your invite and joined your team.`,
    entityType: 'worker', entityId: workerId,
  });

  return true;
}

/**
 * Resolves the requester's active company membership AND role in one query.
 * Deliberately separate from resolveActiveCompanyId: that helper swallows
 * all errors (must never fail login/registration over a non-critical JWT
 * claim), whereas authorization for company-invite routes must surface a
 * real 500 on a DB failure rather than silently falling through as "no
 * company." Company-role authorization is re-derived here on every request —
 * there is no company_role JWT/session claim by design (see companyAuth
 * notes in the plan); never trust a cached claim for this decision.
 */
export async function resolveActiveMembership(userId: string): Promise<{ companyId: string; companyRole: string; ownerUserId: string } | null> {
  const r = await query(
    `SELECT em.enterprise_id AS company_id, em.company_role, e.user_id AS owner_user_id
       FROM enterprise_members em JOIN enterprises e ON e.id = em.enterprise_id
      WHERE em.user_id = $1 AND em.status = 'active'`,
    [userId],
  );
  if (!r.rows.length) return null;
  return { companyId: r.rows[0].company_id, companyRole: r.rows[0].company_role, ownerUserId: r.rows[0].owner_user_id };
}

export const companyInviteDeps: CompanyInviteDeps = { query, transaction, notify };
