/** Sessions: the access token, and the rotating refresh token kept in an httpOnly cookie and in Redis. */

import { query, setJSON } from '@funti3r/database';
import { UserRole } from '@funti3r/shared-types';
import { AuthenticationError, generateToken, signInRefusal } from '@funti3r/shared-utils';
import { createHash, randomBytes } from 'crypto';
import express from 'express';
import { resolveActiveCompanyId } from './membership.js';

const REFRESH_TOKEN_TTL_SEC = 60 * 60 * 24 * 7; // 7 days

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// The refresh cookie is only sent to this path, so it must be the path the browser really calls: /auth when it talks to
// the gateway directly (development), /api/auth behind the dashboard's proxy (REFRESH_COOKIE_PATH in the compose file).
export const REFRESH_COOKIE_PATH = process.env.REFRESH_COOKIE_PATH || '/auth';

function setRefreshCookie(res: express.Response, token: string): void {
  res.cookie('refresh_token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: REFRESH_TOKEN_TTL_SEC * 1000,
    path: REFRESH_COOKIE_PATH,
  });
}

/**
 * Signs an account in: a short-lived access token, plus a rotating refresh token in an httpOnly cookie. The only place
 * a session is made (register, login, dev sign-in, recovery, refresh), so one rule holds everywhere: role, email and
 * company come from the database, never from a request or a cached session, and a suspended or closed account gets
 * no session at all. The refresh session stores just the user id.
 */
export async function issueSession(
  res: express.Response,
  userId: string,
): Promise<{ accessToken: string; userId: string; email: string; role: UserRole; companyId: string | null }> {
  const user = (await query('SELECT email, role, status FROM users WHERE id = $1', [userId])).rows[0];
  if (!user) throw new AuthenticationError('Account not found');
  const refusal = signInRefusal(user.status);
  if (refusal) throw new AuthenticationError(refusal);
  const companyId = (await resolveActiveCompanyId(userId)) ?? null;
  const accessToken = generateToken(userId, user.email, user.role, companyId ?? undefined);
  const refreshToken = randomBytes(64).toString('hex');
  await setJSON(`refresh:${hashRefreshToken(refreshToken)}`, { userId }, REFRESH_TOKEN_TTL_SEC);
  setRefreshCookie(res, refreshToken);
  return { accessToken, userId, email: user.email, role: user.role, companyId };
}
