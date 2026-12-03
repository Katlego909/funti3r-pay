import { Router } from 'express';
import type { Router as RouterType } from 'express';
import { query, recoveryHold } from '@funti3r/database';
import { randomBytes } from 'crypto';
import { acceptCompanyInvite } from '../lib/companyInvites.js';
import { companyInviteDeps, resolveActiveMembership } from '../lib/membership.js';

const router: RouterType = Router();

// Held after an email recovery: an invited admin could move money at once, with no hold of their own.
router.post('/company/invites', recoveryHold(), async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string;
  if (!requesterId) return res.status(401).json({ error: 'Not authenticated' });

  const { email, companyRole = 'member' } = req.body as { email?: string; companyRole?: string };
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Valid email required' });
  }
  if (!['admin', 'member'].includes(companyRole)) {
    return res.status(400).json({ error: "companyRole must be 'admin' or 'member'" });
  }
  const normalizedEmail = email.toLowerCase();

  try {
    // Diverges from worker invites: authorization here is NOT the platform
    // x-user-role header (any logged-in enterprise user could send worker
    // invites) — it's a fresh enterprise_members lookup, since only
    // owner/admin may invite, and company_role is never cached in the JWT.
    const membership = await resolveActiveMembership(requesterId);
    if (!membership) return res.status(403).json({ error: 'You do not belong to a company' });
    if (!['owner', 'admin'].includes(membership.companyRole)) {
      return res.status(403).json({ error: 'Only company owners and admins can invite teammates' });
    }
    const { companyId } = membership;

    const existingMember = await query(
      `SELECT 1 FROM enterprise_members em
         JOIN users u ON u.id = em.user_id
        WHERE em.enterprise_id = $1 AND u.email = $2 AND em.status = 'active'`,
      [companyId, normalizedEmail],
    );
    if (existingMember.rows.length > 0) {
      return res.status(409).json({ error: 'This person is already part of your company' });
    }

    const existingInvite = await query(
      `SELECT id FROM enterprise_member_invites WHERE enterprise_id = $1 AND email = $2 AND status = 'pending'`,
      [companyId, normalizedEmail],
    );

    const token = randomBytes(32).toString('hex');
    if (existingInvite.rows.length > 0) {
      // Also refresh company_role — a re-invite with a different intended
      // role must not silently keep the stale one (no equivalent concern in
      // the worker flow, which has no per-invite role).
      await query(
        `UPDATE enterprise_member_invites
            SET token = $1, company_role = $2, expires_at = NOW() + INTERVAL '7 days'
          WHERE id = $3`,
        [token, companyRole, existingInvite.rows[0].id],
      );
    } else {
      await query(
        `INSERT INTO enterprise_member_invites (enterprise_id, invited_by, email, company_role, token)
         VALUES ($1, $2, $3, $4, $5)`,
        [companyId, requesterId, normalizedEmail, companyRole, token],
      );
    }

    const baseUrl = process.env.APP_URL || 'http://localhost:3100';
    const inviteUrl = `${baseUrl}/register?role=enterprise&teamInvite=${token}&email=${encodeURIComponent(email)}`;
    return res.status(201).json({ token, inviteUrl });
  } catch (err) {
    next(err);
  }
});

router.get('/company/invites', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string;
  if (!requesterId) return res.status(401).json({ error: 'Not authenticated' });

  try {
    const membership = await resolveActiveMembership(requesterId);
    if (!membership) return res.status(403).json({ error: 'You do not belong to a company' });
    if (!['owner', 'admin'].includes(membership.companyRole)) {
      return res.status(403).json({ error: 'Only company owners and admins can view invites' });
    }

    // Same "ground truth is the members table, not this row's own status"
    // pattern as GET /invites.
    const result = await query(
      `SELECT emi.id, emi.email, emi.company_role, emi.status, emi.created_at, emi.expires_at
         FROM enterprise_member_invites emi
        WHERE emi.enterprise_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM enterprise_members em
              JOIN users u ON u.id = em.user_id
             WHERE em.enterprise_id = emi.enterprise_id AND u.email = emi.email AND em.status = 'active'
          )
        ORDER BY emi.created_at DESC`,
      [membership.companyId],
    );
    return res.json({ invites: result.rows });
  } catch (err) {
    next(err);
  }
});

// Public (see api-gateway PUBLIC_GET_PATTERNS) — same possession-of-token
// authorization model as GET /invites/:token.
router.get('/company/invites/:token', async (req, res, next) => {
  try {
    // INNER JOIN, not LEFT — enterprise_member_invites.enterprise_id
    // correctly FKs enterprises.id from day one, unlike worker_invites'
    // LEFT JOIN which exists only to tolerate its users.id/enterprises.id
    // naming mismatch.
    const result = await query(
      `SELECT emi.email, emi.enterprise_id, emi.company_role, emi.status, emi.expires_at, e.company_name
         FROM enterprise_member_invites emi
         JOIN enterprises e ON e.id = emi.enterprise_id
        WHERE emi.token = $1`,
      [req.params.token],
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Invite not found' });
    const invite = result.rows[0];
    if (invite.status !== 'pending' || new Date(invite.expires_at) < new Date()) {
      return res.status(410).json({ error: 'Invite has expired or already been used' });
    }
    return res.json({
      email: invite.email,
      companyId: invite.enterprise_id,
      companyName: invite.company_name,
      companyRole: invite.company_role,
    });
  } catch (err) {
    next(err);
  }
});

// Kept for an already-registered enterprise user accepting a standalone
// invite (edge case, not the primary path). Same gateway-authenticated
// x-user-id pattern as POST /invites/:token/accept (worker).
router.post('/company/invites/:token/accept', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string;
  if (!requesterId) return res.status(401).json({ error: 'Not authenticated' });

  try {
    const result = await acceptCompanyInvite(req.params.token, requesterId, companyInviteDeps);
    if (result === 'invalid') return res.status(410).json({ error: 'Invite expired or already used' });
    if (result === 'already_member') return res.status(409).json({ error: 'This account already belongs to a company' });
    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// One endpoint serves both "show the team list" and "know my own role" —
// deliberately avoids adding a company_role JWT/session claim for v1.
router.get('/company/members', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string;
  if (!requesterId) return res.status(401).json({ error: 'Not authenticated' });

  try {
    const membership = await resolveActiveMembership(requesterId);
    if (!membership) return res.json({ members: [], myRole: null });

    const result = await query(
      `SELECT em.user_id, u.email, em.company_role, em.created_at
         FROM enterprise_members em
         JOIN users u ON u.id = em.user_id
        WHERE em.enterprise_id = $1 AND em.status = 'active'
        ORDER BY em.created_at ASC`,
      [membership.companyId],
    );
    return res.json({
      members: result.rows.map((r) => ({
        userId: r.user_id,
        email: r.email,
        companyRole: r.company_role,
        joinedAt: r.created_at,
      })),
      myRole: membership.companyRole,
    });
  } catch (err) {
    next(err);
  }
});

// Soft-delete only — never a hard delete, matches the invite-status pattern
// and keeps a history/audit trail. Permission matrix mirrors common SaaS
// conventions: owners can remove anyone but themselves/other owners, admins
// can remove members but not other admins (prevents admins removing each
// other). Self-removal ("leave a company") is a distinct feature, not this one.
// Held too: whoever took over the inbox must not be able to remove the admins who would notice.
router.delete('/company/members/:userId', recoveryHold(), async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string;
  if (!requesterId) return res.status(401).json({ error: 'Not authenticated' });

  const targetUserId = req.params.userId;
  if (targetUserId === requesterId) {
    return res.status(400).json({ error: 'You cannot remove yourself' });
  }

  try {
    const membership = await resolveActiveMembership(requesterId);
    if (!membership) return res.status(403).json({ error: 'You do not belong to a company' });
    if (!['owner', 'admin'].includes(membership.companyRole)) {
      return res.status(403).json({ error: 'Only company owners and admins can remove teammates' });
    }

    const targetRes = await query(
      `SELECT company_role FROM enterprise_members
        WHERE enterprise_id = $1 AND user_id = $2 AND status = 'active'`,
      [membership.companyId, targetUserId],
    );
    if (!targetRes.rows.length) {
      return res.status(404).json({ error: 'This person is not part of your company' });
    }
    const targetRole = targetRes.rows[0].company_role;

    if (targetRole === 'owner') {
      return res.status(403).json({ error: 'The company owner cannot be removed' });
    }
    if (membership.companyRole === 'admin' && targetRole === 'admin') {
      return res.status(403).json({ error: 'Only the owner can remove another admin' });
    }

    await query(
      `UPDATE enterprise_members SET status = 'removed', updated_at = NOW()
        WHERE enterprise_id = $1 AND user_id = $2`,
      [membership.companyId, targetUserId],
    );
    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
