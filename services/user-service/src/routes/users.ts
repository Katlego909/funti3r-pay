import { Router } from 'express';
import type { Router as RouterType } from 'express';
import { query, transaction } from '@funti3r/database';
import { createLogger, forwardedHeaders, getLogContext, IDENTITY_HEADERS, NotFoundError, stampIdentity, ValidationError } from '@funti3r/shared-utils';
import express from 'express';
import { closeAccount, closureBlockers, type ClosureDeps } from '../lib/accountClosure.js';
import { resolveActiveMembership } from '../lib/membership.js';

const logger = createLogger('UserService');
const router: RouterType = Router();

/** Resolves the `enterprises.id` for a user, or null if they have no company profile yet. */
/** True if `workerId` is an active worker of company `companyId` (enterprises.id). */
async function isOwnWorker(companyId: string, workerId: string): Promise<boolean> {
  const r = await query(
    `SELECT 1 FROM enterprise_workers WHERE enterprise_id = $1 AND worker_id = $2 AND status = 'active'`,
    [companyId, workerId],
  );
  return r.rows.length > 0;
}

/**
 * GET /users/summary — the calling enterprise's own team size, by role.
 * (Not a platform-wide count — every caller here is the enterprise dashboard's
 * own overview stat, so scoping to "my workers" is the correct contract.)
 */
router.get('/users/summary', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;
  if (requesterRole !== 'enterprise' || !requesterId) {
    return res.status(403).json({ error: 'Enterprise role required' });
  }

  try {
    const membership = await resolveActiveMembership(requesterId);
    if (!membership) return res.json({ total: 0, byRole: {} });
    const enterpriseId = membership.companyId;

    const total = await query(
      `SELECT COUNT(*) AS total FROM enterprise_workers WHERE enterprise_id = $1 AND status = 'active'`,
      [enterpriseId],
    );
    const byRole = await query(
      `SELECT u.role, COUNT(*) AS count
         FROM enterprise_workers ew JOIN users u ON u.id = ew.worker_id
        WHERE ew.enterprise_id = $1 AND ew.status = 'active'
        GROUP BY u.role`,
      [enterpriseId],
    );
    res.json({
      total: Number(total.rows[0].total),
      byRole: Object.fromEntries(byRole.rows.map((r) => [r.role, Number(r.count)])),
    });
  } catch (err) {
    next(err);
  }
});

/** GET /users — the calling enterprise's own workers (optionally filtered by search). */
router.get('/users', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;
  if (requesterRole !== 'enterprise' || !requesterId) {
    return res.status(403).json({ error: 'Enterprise role required' });
  }

  try {
    const membership = await resolveActiveMembership(requesterId);
    if (!membership) return res.json({ users: [], total: 0 });
    const enterpriseId = membership.companyId;

    const search = req.query.search as string | undefined;
    const limit = Math.min(Number(req.query.limit ?? 50), 500);
    const offset = Number(req.query.offset ?? 0);

    let sql = `SELECT u.id, u.email, u.role, u.status, u.country, u.preferred_currency, u.stellar_public_key,
                      u.created_at
                 FROM enterprise_workers ew JOIN users u ON u.id = ew.worker_id
                WHERE ew.enterprise_id = $1 AND ew.status = 'active'`;
    const params: any[] = [enterpriseId];

    if (search) {
      sql += ` AND (u.email ILIKE $${params.length + 1} OR u.first_name ILIKE $${params.length + 1} OR u.last_name ILIKE $${params.length + 1})`;
      params.push(`%${search}%`);
    }

    const countSql = sql;
    const countParams = [...params];

    sql += ` ORDER BY u.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(limit, offset);

    const result = await query(sql, params);
    const total = await query(`SELECT COUNT(*) AS total FROM (${countSql}) t`, countParams);

    res.json({
      users: result.rows,
      total: Number(total.rows[0].total),
    });
  } catch (err) {
    next(err);
  }
});

/** GET /users/:id — self-lookup, or an enterprise looking up one of its own workers. */
router.get('/users/:id', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;

  try {
    const isSelf = requesterId === req.params.id;
    let membership: { companyId: string; companyRole: string; ownerUserId: string } | null = null;
    if (requesterRole === 'enterprise' && requesterId) {
      membership = await resolveActiveMembership(requesterId);
    }
    let isOwner = false;
    if (!isSelf && membership) {
      isOwner = await isOwnWorker(membership.companyId, req.params.id);
    }
    if (!isSelf && !isOwner) {
      return res.status(403).json({ error: 'Not authorized to view this user' });
    }

    // Company fields are resolved via enterprise_members (not the owner-only
    // enterprises.user_id) so an admin/member teammate's self-lookup sees the
    // same company name as the owner — same fix as the Phase 2 cutover.
    const companyId = isSelf ? (membership?.companyId ?? null) : null;
    const result = await query(
      `SELECT u.id, u.email, u.role, u.status, u.country, u.preferred_currency,
              u.created_at,
              e.company_name, e.company_registration, e.country AS company_country
         FROM users u
         LEFT JOIN enterprises e ON e.id = $2
        WHERE u.id = $1`,
      [req.params.id, companyId],
    );
    if (result.rows.length === 0) throw new NotFoundError('User');
    res.json(result.rows[0]);
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /users/me/preferred-currency — the authenticated worker chooses the
 * currency they are paid in. Body: { currency }.
 */
const ALLOWED_PAYOUT_CURRENCIES = ['USDC', 'NGN', 'KES', 'GHS', 'ZAR', 'UGX'];
const setPreferredCurrencyHandler = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const userId = req.headers['x-user-id'] as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const currency = String((req.body as any)?.currency || '').toUpperCase();
  if (!ALLOWED_PAYOUT_CURRENCIES.includes(currency)) {
    return res.status(400).json({ error: `Unsupported currency. Allowed: ${ALLOWED_PAYOUT_CURRENCIES.join(', ')}` });
  }
  try {
    const result = await query(
      'UPDATE users SET preferred_currency = $1, updated_at = NOW() WHERE id = $2 RETURNING preferred_currency',
      [currency, userId],
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found' });
    res.json({ preferredCurrency: result.rows[0].preferred_currency });
  } catch (err) {
    next(err);
  }
};
router.put('/users/me/preferred-currency', setPreferredCurrencyHandler);
router.put('/api/users/me/preferred-currency', setPreferredCurrencyHandler);

/**
 * PATCH /users/me — update mutable profile fields for the authenticated user.
 * Enterprise: updates company_name/company_registration/company_country in
 * the enterprises table (company_country is the company's country of
 * incorporation — distinct from the account holder's personal `country`).
 * Any role: updates first_name, last_name, phone, country in users.
 */
const patchMeHandler = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const userId = req.headers['x-user-id'] as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });

  const { company_name, company_registration, company_country, first_name, last_name, phone, country } =
    req.body as Record<string, string | undefined>;

  try {
    const userCols: string[] = [];
    const userVals: unknown[] = [];
    if (first_name !== undefined) { userCols.push(`first_name = $${userCols.length + 1}`); userVals.push(first_name); }
    if (last_name  !== undefined) { userCols.push(`last_name = $${userCols.length + 1}`);  userVals.push(last_name); }
    if (phone      !== undefined) { userCols.push(`phone = $${userCols.length + 1}`);       userVals.push(phone); }
    if (country    !== undefined) { userCols.push(`country = $${userCols.length + 1}`);     userVals.push(country); }

    if (userCols.length > 0) {
      await query(
        `UPDATE users SET ${userCols.join(', ')}, updated_at = NOW() WHERE id = $${userCols.length + 1}`,
        [...userVals, userId],
      );
    }

    if (company_name !== undefined || company_registration !== undefined || company_country !== undefined) {
      // company_name is NOT NULL on enterprises — resolve it from the request
      // or an existing row before inserting, since this save might only be
      // touching company_registration/company_country.
      const existing = await query('SELECT company_name FROM enterprises WHERE user_id = $1', [userId]);
      const resolvedName = company_name ?? existing.rows[0]?.company_name;
      if (!resolvedName) {
        return res.status(400).json({ error: 'company_name is required before setting other company fields' });
      }
      const enterpriseRow = await query(
        `INSERT INTO enterprises (user_id, company_name, company_registration, country)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET
           company_name = EXCLUDED.company_name,
           company_registration = COALESCE($3, enterprises.company_registration),
           country = COALESCE($4, enterprises.country),
           updated_at = NOW()
         RETURNING id`,
        [userId, resolvedName, company_registration ?? null, company_country ?? null],
      );

      // This is the lazy company-creation path (registration itself doesn't
      // create one) — without this, resolveActiveCompanyId would stay null
      // forever for every company created from here on, since only migration
      // 007's one-time backfill populates enterprise_members otherwise.
      await query(
        `INSERT INTO enterprise_members (enterprise_id, user_id, company_role)
         VALUES ($1, $2, 'owner')
         ON CONFLICT (enterprise_id, user_id) DO NOTHING`,
        [enterpriseRow.rows[0].id, userId],
      );
    }

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
};
router.patch('/users/me', patchMeHandler);
router.patch('/api/users/me', patchMeHandler);

/**
 * GET /users/me/export — the personal data user-service holds about the caller, for "Download my data" (POPIA s23 /
 * NDPA access right). The dashboard adds KYC, payments, escrows and cash-outs from their own services. Never includes
 * the wallet's secret key or a passkey's public key material.
 */
router.get('/users/me/export', async (req, res, next) => {
  const userId = req.headers['x-user-id'] as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const [profile, company, memberships, passkeys, notifications] = await Promise.all([
      query(
        `SELECT id, email, role, status, first_name, last_name, phone, country, preferred_currency,
                stellar_public_key, recovered_at, created_at, updated_at
           FROM users WHERE id = $1`,
        [userId],
      ),
      query('SELECT company_name, company_registration, country, created_at FROM enterprises WHERE user_id = $1', [userId]),
      query(
        `SELECT e.company_name, m.company_role, m.status, m.created_at
           FROM enterprise_members m JOIN enterprises e ON e.id = m.enterprise_id WHERE m.user_id = $1`,
        [userId],
      ),
      query('SELECT origin, transports, created_at FROM user_credentials WHERE user_id = $1', [userId]),
      query('SELECT type, title, body, read_at, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC', [userId]),
    ]);
    if (!profile.rows[0]) throw new NotFoundError('User');
    res.json({
      profile: profile.rows[0],
      company: company.rows[0] ?? null,
      memberships: memberships.rows,
      passkeys: passkeys.rows,
      notifications: notifications.rows,
    });
  } catch (err) {
    next(err);
  }
});

const PAYMENT_SERVICE_URL = process.env.PAYMENT_SERVICE_URL || 'http://localhost:3002';

function closureDeps(req: express.Request): ClosureDeps {
  return {
    query,
    transaction: (fn) => transaction((client) => fn({ query: (sql, params) => client.query(sql, params as unknown[]) })),
    // Asks as the caller: their gateway-verified identity is re-signed for payment-service, which trusts nothing else.
    paymentBlockers: async () => {
      const headers: Record<string, string> = {};
      for (const h of IDENTITY_HEADERS) {
        const v = req.headers[h];
        if (typeof v === 'string') headers[h] = v;
      }
      stampIdentity(headers);
      const r = await fetch(`${PAYMENT_SERVICE_URL}/wallets/me/closure-check`, {
        headers: { ...headers, ...forwardedHeaders() },
        signal: AbortSignal.timeout(20_000),
      });
      if (!r.ok) throw new Error(`payment-service closure check returned ${r.status}`);
      return ((await r.json()) as { blockers: string[] }).blockers;
    },
  };
}

/** GET /users/me/closure — what still stops the caller closing their account. */
router.get('/users/me/closure', async (req, res, next) => {
  const userId = req.headers['x-user-id'] as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  try {
    res.json({ blockers: await closureBlockers(userId, closureDeps(req)) });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /users/me/close  Body: { confirmEmail }
 * Closes the caller's account for good. The email must be typed back, so a stray click or forged request cannot do it.
 * 409 with the blockers when something would be lost; the client signs out after a 200.
 */
router.post('/users/me/close', async (req, res, next) => {
  const userId = req.headers['x-user-id'] as string | undefined;
  const role = req.headers['x-user-role'] as string | undefined;
  if (!userId || !role) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const user = (await query('SELECT email FROM users WHERE id = $1', [userId])).rows[0];
    if (!user) throw new NotFoundError('User');
    const confirm = String((req.body as { confirmEmail?: unknown })?.confirmEmail ?? '').trim().toLowerCase();
    if (confirm !== String(user.email).toLowerCase()) throw new ValidationError('Type your account email to confirm');

    const result = await closeAccount(userId, role, getLogContext()?.requestId, closureDeps(req));
    if (!result.closed) return res.status(409).json({ error: 'This account cannot be closed yet', blockers: result.blockers });
    logger.info('Account closed', { userId });
    res.json({ closed: true });
  } catch (err) {
    next(err);
  }
});

export default router;
