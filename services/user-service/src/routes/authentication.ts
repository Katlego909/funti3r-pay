import { Router } from 'express';
import type { Router as RouterType } from 'express';
import { deleteKey, getJSON, query, setJSON } from '@funti3r/database';
import { AuthenticationError, createLogger, NotFoundError, ValidationError } from '@funti3r/shared-utils';
import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import express from 'express';
import { CHALLENGE_TTL_SEC, LOGIN_SESSION_EXPIRED, RP_ID, RP_ORIGINS } from '../config.js';
import { allowedOrigin } from '../lib/authPolicy.js';
import { registerAuthRoute } from '../lib/authRoute.js';
import { decoyCredentialId } from '../lib/loginDecoy.js';
import { findCredential, toBase64Url } from '../lib/passkeys.js';
import { hashRefreshToken, issueSession, presentedRefreshToken, REFRESH_COOKIE_PATH } from '../lib/session.js';

const logger = createLogger('UserService');
const router: RouterType = Router();

/**
 * POST /auth/login/start
 * Body: { email }
 * Returns WebAuthn authentication options.
 */
const loginStartHandler = async (req: express.Request, res: express.Response): Promise<express.Response | undefined> => {
  const { email, origin } = req.body as { email: string; origin?: string };
  if (!email) throw new ValidationError('email is required');

  const clientOrigin = allowedOrigin(origin || req.headers.origin, RP_ORIGINS);
  if (!clientOrigin) return res.status(400).json({ error: 'Passkeys cannot be used from this site' });

  const userRow = await query(
    `SELECT u.id, uc.credential_id, uc.transports
         FROM users u
         JOIN user_credentials uc ON uc.user_id = u.id
        WHERE u.email = $1 AND uc.origin = $2
        ORDER BY uc.created_at`,
    [email, clientOrigin],
  );
  if (userRow.rows.length === 0) {
    // Answer exactly as for a real account, naming a credential that cannot exist; the ceremony then fails like a
    // wrong passkey. Otherwise this endpoint would tell anyone which emails have accounts.
    const decoyId = decoyCredentialId(email, clientOrigin);
    const options = await generateAuthenticationOptions({
      rpID: RP_ID,
      userVerification: 'required',
      allowCredentials: [{ id: decoyId, transports: ['internal'] }],
    });
    await setJSON(`auth:decoy:${decoyId}`, { challenge: options.challenge }, CHALLENGE_TTL_SEC);
    return res.json(options);
  }

  const userId = userRow.rows[0].id;

  // Every passkey the account holds on this site: the browser offers whichever one this device has.
  const options = await generateAuthenticationOptions({
    rpID: RP_ID,
    userVerification: 'required',
    allowCredentials: userRow.rows.map((r) => ({
      id: toBase64Url(r.credential_id),
      transports: r.transports ?? ['internal'],
    })),
  });

  await setJSON(`auth:${userId}`, { challenge: options.challenge }, CHALLENGE_TTL_SEC);

  res.json(options);
};

registerAuthRoute(router, 'login/start', loginStartHandler);

/**
 * POST /auth/login/finish
 * Body: { email, credential: AuthenticationResponseJSON }
 * Verifies the WebAuthn assertion and returns a JWT.
 */
const loginFinishHandler = async (req: express.Request, res: express.Response): Promise<express.Response | undefined> => {
  const { email, credential, origin } = req.body as {
    email: string;
    credential: Record<string, unknown>;
    origin?: string;
  };
  if (!email || !credential) throw new ValidationError('email and credential are required');

  const clientOrigin = allowedOrigin(origin || req.headers.origin, RP_ORIGINS);
  if (!clientOrigin) return res.status(400).json({ error: 'Passkeys cannot be used from this site' });

  const userRow = await query<{ id: string; credential_id: string; public_key: string; counter: number; transports: string[] | null }>(
    `SELECT u.id, uc.credential_id, uc.public_key, uc.counter, uc.transports
         FROM users u
         JOIN user_credentials uc ON uc.user_id = u.id
        WHERE u.email = $1 AND uc.origin = $2`,
    [email, clientOrigin],
  );
  // Every outcome below has to look the same whether or not the account exists (see login/start).
  if (userRow.rows.length === 0) {
    const decoySession = await getJSON<{ challenge: string }>(`auth:decoy:${decoyCredentialId(email, clientOrigin)}`);
    if (!decoySession) return res.status(400).json({ error: LOGIN_SESSION_EXPIRED });
    throw new AuthenticationError('Passkey verification failed');
  }

  const userId = userRow.rows[0].id;
  // The passkey the browser answered with. One that is none of the account's fails like a wrong passkey.
  const stored = findCredential(userRow.rows, (credential as { id?: unknown }).id);
  if (!stored) throw new AuthenticationError('Passkey verification failed');
  const { credential_id, public_key, counter } = stored;

  const session = await getJSON<{ challenge: string }>(`auth:${userId}`);
  if (!session) {
    return res.status(400).json({ error: LOGIN_SESSION_EXPIRED });
  }
  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verification = await verifyAuthenticationResponse({
      response: credential as unknown as Parameters<typeof verifyAuthenticationResponse>[0]['response'],
      expectedChallenge: session.challenge,
      expectedOrigin: clientOrigin,
      expectedRPID: RP_ID,
      requireUserVerification: true,
      credential: {
        id: Buffer.from(credential_id, 'base64').toString('base64url'),
        publicKey: Buffer.from(public_key, 'base64'),
        counter,
      },
    });
  } catch (verifyErr) {
    // The library throws plain Errors for a wrong credential, challenge or origin: all the same "wrong passkey" to
    // the caller (a 500 here would also tell a real account from a decoy).
    logger.warn('login/finish: WebAuthn verification threw', { email, error: String(verifyErr) });
    throw new AuthenticationError('Passkey verification failed');
  }

  if (!verification.verified) throw new AuthenticationError('Passkey verification failed');

  // Update this passkey's signature counter (replay-attack prevention) and when it was last used: only this passkey's,
  // the account's others keep their own.
  await query(
    'UPDATE user_credentials SET counter = $1, last_used_at = NOW() WHERE credential_id = $2',
    [verification.authenticationInfo.newCounter, credential_id],
  );

  await deleteKey(`auth:${userId}`);

  res.json(await issueSession(req, res, userId)); // refuses a suspended or closed account
};

registerAuthRoute(router, 'login/finish', loginFinishHandler);

/**
 * POST /auth/dev-login  (DEVELOPMENT ONLY)
 * Body: { email }
 * Signs a user in by email with no passkey, i.e. anyone who knows an address can become that user, so it is OFF unless
 * ENABLE_DEV_LOGIN=true is set explicitly, and it never works when NODE_ENV=production.
 * Exists so local testing doesn't require re-registering a passkey every time
 * (passkeys are device/browser/origin-scoped and wiped on DB resets).
 */
const devLoginHandler = async (req: express.Request, res: express.Response): Promise<express.Response | undefined> => {
  if (process.env.NODE_ENV === 'production' || process.env.ENABLE_DEV_LOGIN !== 'true') {
    return res.status(404).json({ error: 'Not found' });
  }
  try {
    const { email } = req.body as { email: string };
    if (!email) throw new ValidationError('email is required');

    const result = await query('SELECT id FROM users WHERE email = $1', [email]);
    if (result.rows.length === 0) throw new NotFoundError('User');

    const signedIn = await issueSession(req, res, result.rows[0].id);
    logger.info('dev-login: signed in without passkey', { userId: signedIn.userId, email, role: signedIn.role });
    res.json(signedIn);
  } catch (err) {
    if (err instanceof NotFoundError) return res.status(404).json({ error: 'No account with that email' });
    throw err;
  }
};

router.post('/auth/dev-login', devLoginHandler);
router.post('/login/dev-login', devLoginHandler);
router.post('/api/auth/dev-login', devLoginHandler);

/**
 * POST /auth/refresh
 * Uses the httpOnly refresh_token cookie (a native app: refreshToken in the body) to issue a new access token.
 */
const refreshHandler = async (req: express.Request, res: express.Response): Promise<void> => {
  const token = presentedRefreshToken(req);
  if (!token) throw new AuthenticationError('No refresh token');

  const session = await getJSON<{ userId: string }>(`refresh:${hashRefreshToken(token)}`);
  if (!session) throw new AuthenticationError('Refresh token expired or invalid');

  // Rotate: the old token is spent whatever happens next. The new session is minted from the database, so a role
  // change (an admin granted or revoked), a suspension or a closure takes effect at the next refresh, within one
  // access-token lifetime (15 minutes), on every device.
  await deleteKey(`refresh:${hashRefreshToken(token)}`);
  // Who the session belongs to, not just a token: the apps keep showing (and checking) the account the server has.
  res.json(await issueSession(req, res, session.userId));
};

registerAuthRoute(router, 'refresh', refreshHandler);

/**
 * POST /auth/logout
 * Clears the refresh token from Redis and the cookie.
 */
const logoutHandler = async (req: express.Request, res: express.Response): Promise<void> => {
  const token = presentedRefreshToken(req);
  if (token) await deleteKey(`refresh:${hashRefreshToken(token)}`);
  res.clearCookie('refresh_token', { path: REFRESH_COOKIE_PATH });
  res.json({ message: 'Logged out' });
};

registerAuthRoute(router, 'logout', logoutHandler);

export default router;
