import { Router } from 'express';
import type { Router as RouterType } from 'express';
import { query } from '@funti3r/database';
import { isUuid } from '@funti3r/shared-utils';
import { randomBytes } from 'crypto';
import { acceptWorkerInvite, resolveActiveMembership } from '../lib/membership.js';

const router: RouterType = Router();

router.post('/invites', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string;
  const requesterRole = req.headers['x-user-role'] as string;
  if (requesterRole !== 'enterprise') return res.status(403).json({ error: 'Enterprise role required' });

  const { email } = req.body as { email?: string };
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Valid email required' });
  }
  const normalizedEmail = email.toLowerCase();

  try {
    // worker_invites.enterprise_id stores the company OWNER's users.id, not
    // the requester's own id — resolve membership first so an invited
    // admin/member teammate (not just the owner) can invite workers too.
    const membership = await resolveActiveMembership(requesterId);
    if (!membership) return res.status(403).json({ error: 'You do not belong to a company' });
    const ownerUserId = membership.ownerUserId;

    // Don't re-invite someone already an active worker of THIS enterprise —
    // a worker can legitimately work for multiple companies, so this is
    // scoped to the requester's company, not a global "already a worker" check.
    const existingWorker = await query(
      `SELECT 1 FROM enterprise_workers ew
         JOIN enterprises e ON e.id = ew.enterprise_id
         JOIN users u ON u.id = ew.worker_id
        WHERE e.user_id = $1 AND u.email = $2 AND ew.status = 'active'`,
      [ownerUserId, normalizedEmail],
    );
    if (existingWorker.rows.length > 0) {
      return res.status(409).json({ error: 'This person is already part of your team' });
    }

    // Reuse/refresh an existing pending invite instead of piling up duplicate
    // rows for the same email — a re-invite reads as "resend", so old copies
    // of the link correctly stop working once the token is regenerated.
    const existingInvite = await query(
      `SELECT id FROM worker_invites WHERE enterprise_id = $1 AND email = $2 AND status = 'pending'`,
      [ownerUserId, normalizedEmail],
    );

    const token = randomBytes(32).toString('hex');
    if (existingInvite.rows.length > 0) {
      await query(
        `UPDATE worker_invites SET token = $1, expires_at = NOW() + INTERVAL '7 days' WHERE id = $2`,
        [token, existingInvite.rows[0].id],
      );
    } else {
      await query(
        `INSERT INTO worker_invites (enterprise_id, email, token) VALUES ($1, $2, $3)`,
        [ownerUserId, normalizedEmail, token],
      );
    }

    const baseUrl = process.env.APP_URL || 'http://localhost:3100';
    const inviteUrl = `${baseUrl}/register?role=worker&invite=${token}&email=${encodeURIComponent(email)}`;
    return res.status(201).json({ token, inviteUrl });
  } catch (err) {
    next(err);
  }
});

router.get('/invites', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string;
  const requesterRole = req.headers['x-user-role'] as string;
  if (requesterRole !== 'enterprise') return res.status(403).json({ error: 'Enterprise role required' });

  try {
    const membership = await resolveActiveMembership(requesterId);
    if (!membership) return res.json({ invites: [] });

    // Exclude invites whose email is already an active worker of this
    // enterprise, regardless of the invite row's own `status` — an older
    // invite can be left 'pending' in the DB even after the person joined
    // through a separate, later invite. Ground truth is enterprise_workers,
    // not this row's status column.
    const result = await query(
      `SELECT wi.id, wi.email, wi.status, wi.created_at, wi.expires_at
         FROM worker_invites wi
        WHERE wi.enterprise_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM enterprise_workers ew
              JOIN enterprises e ON e.id = ew.enterprise_id
              JOIN users u ON u.id = ew.worker_id
             WHERE e.user_id = wi.enterprise_id AND u.email = wi.email AND ew.status = 'active'
          )
        ORDER BY wi.created_at DESC`,
      [membership.ownerUserId],
    );
    return res.json({ invites: result.rows });
  } catch (err) {
    next(err);
  }
});

router.delete('/invites/:id', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string;
  const requesterRole = req.headers['x-user-role'] as string;
  if (requesterRole !== 'enterprise') return res.status(403).json({ error: 'Enterprise role required' });

  // Guard the uuid cast — a malformed id would otherwise throw in pg and 500.
  if (!isUuid(req.params.id)) {
    return res.status(404).json({ error: 'Pending invite not found' });
  }

  try {
    // Same authorization as POST /invites: any active member of the company
    // may manage its worker invites, scoped via the owner's users.id.
    const membership = await resolveActiveMembership(requesterId);
    if (!membership) return res.status(403).json({ error: 'You do not belong to a company' });

    // Hard delete, pending rows only — accepted invites are join history, and
    // deleting the row kills the emailed link (GET /invites/:token → 404).
    const result = await query(
      `DELETE FROM worker_invites WHERE id = $1 AND enterprise_id = $2 AND status = 'pending' RETURNING id`,
      [req.params.id, membership.ownerUserId],
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Pending invite not found' });
    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.get('/invites/:token', async (req, res, next) => {
  try {
    const result = await query(
      `SELECT wi.id, wi.enterprise_id, wi.email, wi.status, wi.expires_at, e.company_name
         FROM worker_invites wi
         LEFT JOIN enterprises e ON e.user_id = wi.enterprise_id
        WHERE wi.token = $1`,
      [req.params.token],
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Invite not found' });
    const invite = result.rows[0];
    if (invite.status !== 'pending' || new Date(invite.expires_at) < new Date()) {
      return res.status(410).json({ error: 'Invite has expired or already been used' });
    }
    return res.json({ email: invite.email, enterpriseId: invite.enterprise_id, companyName: invite.company_name });
  } catch (err) {
    next(err);
  }
});

// Kept for a worker who already has an account (invited to a second company,
// or the registration-time atomic accept below couldn't run for some reason).
// The primary path is now inviteToken passed directly to /auth/register/finish.
router.post('/invites/:token/accept', async (req, res, next) => {
  const workerId = req.headers['x-user-id'] as string;
  if (!workerId) return res.status(401).json({ error: 'Not authenticated' });

  try {
    const accepted = await acceptWorkerInvite(req.params.token, workerId);
    if (!accepted) return res.status(410).json({ error: 'Invite expired or already used' });
    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
