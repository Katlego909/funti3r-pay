import { Router } from 'express';
import type { Router as RouterType } from 'express';
import { deleteKey, getJSON, query, RECOVERY_HOLD_MS, setJSON } from '@funti3r/database';
import { UserRole } from '@funti3r/shared-types';
import { createLogger } from '@funti3r/shared-utils';
import { randomBytes } from 'crypto';
import express from 'express';
import { registerAuthRoute } from '../lib/authRoute.js';
import { sendRecoveryEmail } from '../lib/email.js';
import { hashRefreshToken, issueSession } from '../lib/session.js';

const logger = createLogger('UserService');
const router: RouterType = Router();

const RECOVERY_TTL_SEC = 15 * 60; // 15 minutes

/**
 * POST /auth/recovery/start
 * Body: { email }
 * Sends a magic sign-in link to the user's email for re-enrolling a passkey
 * on a new device. Always responds 200 even if the email is unknown (prevents
 * email enumeration).
 */
const recoveryStartHandler = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const { email } = req.body as { email?: string };
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Valid email required' });
  }

  try {
    const result = await query(
      'SELECT id, role FROM users WHERE email = $1',
      [email.toLowerCase()],
    );

    // Always return 200 — don't reveal whether the account exists
    if (!result.rows.length) {
      return res.json({ ok: true });
    }

    const { id: userId, role } = result.rows[0];
    const token = randomBytes(32).toString('hex');
    const tokenHash = hashRefreshToken(token); // reuse sha256 helper

    await setJSON(
      `recovery:${tokenHash}`,
      { userId, email: email.toLowerCase(), role },
      RECOVERY_TTL_SEC,
    );

    const appUrl = process.env.APP_URL || 'http://localhost:3100';
    const link = `${appUrl}/recovery/verify?token=${token}`;

    await sendRecoveryEmail(email.toLowerCase(), link);

    return res.json({ ok: true });
  } catch (err) {
    next(err);
  }
};

registerAuthRoute(router, 'recovery/start', recoveryStartHandler, { bareAlias: false });

/**
 * POST /auth/recovery/verify
 * Body: { token }
 * Verifies the magic link token, issues an access + refresh token pair,
 * and deletes the recovery token (single-use).
 */
const recoveryVerifyHandler = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const { token } = req.body as { token?: string };
  if (!token) return res.status(400).json({ error: 'Token required' });

  try {
    const tokenHash = hashRefreshToken(token);
    const session = await getJSON<{ userId: string; email: string; role: UserRole }>(
      `recovery:${tokenHash}`,
    );

    if (!session) {
      return res.status(410).json({ error: 'Link has expired or already been used' });
    }

    // Single-use: delete immediately
    await deleteKey(`recovery:${tokenHash}`);

    // Recorded before any session exists, so a failed write issues no session. payment-service holds money
    // movements for RECOVERY_HOLD_MS after this (@funti3r/database recoveryHold); the same 48h is reported to the user here.
    const recovered = await query<{ recovered_at: Date }>(
      'UPDATE users SET recovered_at = NOW() WHERE id = $1 RETURNING recovered_at',
      [session.userId],
    );
    const recoveredAt = recovered.rows[0]?.recovered_at;
    if (!recoveredAt) return res.status(410).json({ error: 'Link has expired or already been used' });
    const moneyHeldUntil = new Date(new Date(recoveredAt).getTime() + RECOVERY_HOLD_MS).toISOString();

    const signedIn = await issueSession(res, session.userId); // refuses a suspended or closed account
    logger.info('recovery/verify: session issued', { userId: session.userId });
    return res.json({ ...signedIn, moneyHeldUntil });
  } catch (err) {
    next(err);
  }
};

registerAuthRoute(router, 'recovery/verify', recoveryVerifyHandler, { bareAlias: false });

export default router;
