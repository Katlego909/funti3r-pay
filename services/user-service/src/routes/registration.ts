import { Router } from 'express';
import type { Router as RouterType } from 'express';
import { deleteKey, getJSON, isUniqueViolation, notify, query, setJSON } from '@funti3r/database';
import { UserRole } from '@funti3r/shared-types';
import { createLogger, encryptToString, stellarNetwork, ValidationError } from '@funti3r/shared-utils';
import { generateRegistrationOptions, verifyRegistrationResponse } from '@simplewebauthn/server';
import type { AuthenticatorTransport } from '@simplewebauthn/server';
import { Keypair } from '@stellar/stellar-sdk';
import { randomBytes, randomUUID } from 'crypto';
import express from 'express';
import { CHALLENGE_TTL_SEC, RP_ID, RP_NAME, RP_ORIGINS } from '../config.js';
import { allowedOrigin, selfRegisterRole } from '../lib/authPolicy.js';
import { registerAuthRoute } from '../lib/authRoute.js';
import { acceptCompanyInvite } from '../lib/companyInvites.js';
import { acceptWorkerInvite, companyInviteDeps } from '../lib/membership.js';
import { cleanLabel, toBase64Url } from '../lib/passkeys.js';
import { issueSession } from '../lib/session.js';
import { hasSessionFor } from '../lib/sessionAuth.js';

const logger = createLogger('UserService');
const router: RouterType = Router();

/**
 * Testnet only: fund a new EMPLOYER's wallet from Friendbot, standing in for the XLM an employer deposits themselves on
 * mainnet. Workers are never funded here: payment-service creates their account the first time money is sent to them,
 * with every reserve paid by the platform sponsor (lib/workerAccounts.ts), on testnet and mainnet alike.
 * Best-effort: never throws.
 */
async function fundTestnetEmployer(publicKey: string): Promise<void> {
  if (stellarNetwork().isMainnet) return;
  try {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${publicKey}`);
    if (res.ok) {
      logger.info('Funded testnet account via Friendbot', { publicKey });
    } else {
      logger.warn('Friendbot funding non-OK', { publicKey, status: res.status });
    }
  } catch (err) {
    logger.warn('Friendbot funding failed (account still usable once funded)', { publicKey, error: String(err) });
  }
}

/**
 * POST /auth/register/start
 * Body: { email, role }
 * Returns WebAuthn registration options and stores the challenge in Redis.
 */
const registerStartHandler = async (req: express.Request, res: express.Response): Promise<express.Response | undefined> => {
  const { email } = req.body;
  // Anyone may sign up as an employer or a worker, never as a platform admin (granted by hand: scripts/grant-admin.ts).
  const role = selfRegisterRole(req.body?.role);

  if (!email) {
    return res.status(400).json({ error: 'Email is required' });
  }
  if (!role) {
    return res.status(400).json({ error: 'Role must be enterprise or worker' });
  }

  // Someone signed in as this account (a recovery link, or already in) is adding a passkey: leave out the ones the
  // account already has, so a device is not enrolled twice. Not offered without that session, or this public route would
  // list any email's passkeys.
  const clientOrigin = allowedOrigin(req.body?.origin || req.headers.origin, RP_ORIGINS);
  const existing = await query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
  const own = existing.rows[0] && clientOrigin && hasSessionFor(req, existing.rows[0].id)
    ? (await query<{ credential_id: string; transports: string[] | null }>(
        'SELECT credential_id, transports FROM user_credentials WHERE user_id = $1 AND origin = $2', [existing.rows[0].id, clientOrigin])).rows
    : [];

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    excludeCredentials: own.map((c) => ({ id: toBase64Url(c.credential_id), transports: (c.transports ?? undefined) as AuthenticatorTransport[] | undefined })),
    rpID: RP_ID,
    userName: email,
    // A fresh random WebAuthn user handle per registration attempt — deriving
    // it from the email local-part let two different accounts sharing a
    // local-part (e.g. john@companyA.com vs john@companyB.com) collide on
    // the same platform authenticator's resident-credential slot. Login
    // looks credentials up by credential_id, never by this handle, so it
    // doesn't need to be reproducible.
    userID: new Uint8Array(randomBytes(32)),
    userDisplayName: email.split('@')[0] || 'User',
    attestationType: 'none',
    authenticatorSelection: {
      // Only platform authenticators: Windows Hello, Touch ID, etc
      authenticatorAttachment: 'platform',
      residentKey: 'preferred',
      userVerification: 'required',
    },
    supportedAlgorithmIDs: [-7, -257], // ES256, RS256 (ES256 is best for platform authenticators)
  });

  // Store the challenge for verification during register/finish
  await setJSON(`reg:${email}`, { challenge: options.challenge, role }, CHALLENGE_TTL_SEC);

  logger.info('register/start: options generated', { email });

  // Return the FULL options object as-is
  res.status(200).json(options);
};

registerAuthRoute(router, 'register/start', registerStartHandler);

/**
 * POST /auth/register/finish
 * Body: { email, credential: RegistrationResponseJSON }
 * Verifies the WebAuthn credential, creates the user with a classic
 * Stellar account, and returns a JWT.
 */
const registerFinishHandler = async (req: express.Request, res: express.Response): Promise<express.Response | undefined> => {
  try {
    const { email, credential, origin, inviteToken, companyInviteToken, label } = req.body as {
      email: string;
      credential: Record<string, unknown>;
      origin?: string;
      label?: string;
      inviteToken?: string;
      companyInviteToken?: string;
    };
    if (!email || !credential) throw new ValidationError('email and credential are required');

    const session = await getJSON<{ challenge: string; role: UserRole }>(`reg:${email}`);
    if (!session) {
      logger.warn('register/finish: challenge not found', { email });
      return res.status(400).json({ error: 'Registration session expired. Please start again.' });
    }

    const clientOrigin = allowedOrigin(origin || req.headers.origin, RP_ORIGINS);
    if (!clientOrigin) return res.status(400).json({ error: 'Passkeys cannot be created from this site' });
    let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
    try {
      verification = await verifyRegistrationResponse({
        response: credential as unknown as Parameters<typeof verifyRegistrationResponse>[0]['response'],
        expectedChallenge: session.challenge,
        expectedOrigin: clientOrigin,
        expectedRPID: RP_ID,
        requireUserVerification: true,
      });
    } catch (verifyErr) {
      // @simplewebauthn/server throws plain Errors (not a distinguishable
      // class) for an expired/mismatched challenge or bad origin — treat any
      // of them as one client-facing validation error instead of guessing
      // the cause from the error message text.
      logger.warn('register/finish: WebAuthn verification threw', { email, error: String(verifyErr) });
      throw new ValidationError('Invalid or expired challenge');
    }

    logger.info('register/finish: credential verified', { email, verified: verification.verified });
    if (!verification.verified || !verification.registrationInfo) {
      return res.status(400).json({ error: 'Passkey verification failed' });
    }

    const { credential: registered, aaguid } = verification.registrationInfo;

    // For platform authenticators (Windows Hello), transports should be ['internal']
    const transports = registered.transports ?? ['internal'];

    // Check if user already exists
    const existingUserRow = await query(
      `SELECT id FROM users WHERE email = $1`,
      [email],
    );

    let userId: string;
    let addsPasskey = false;
    if (existingUserRow.rows.length > 0) {
      userId = existingUserRow.rows[0].id;
      // Adding a passkey to an existing account needs someone already signed in as that account (e.g. via a recovery
      // link, on a new or reset device). This route is public, and registration accepts a passkey made by any client,
      // so without that check anyone who knows an email could add their own passkey (on another of our origins, say)
      // and sign in as that person.
      if (!hasSessionFor(req, userId)) {
        return res.status(409).json({ error: 'This email already has an account. Sign in, or recover access by email.' });
      }
      addsPasskey = true;
    } else {
      // Checked again here, not only at register/start: the role must never be anything anyone may not choose.
      if (!selfRegisterRole(session.role)) return res.status(400).json({ error: 'Role must be enterprise or worker' });
      // New user, given a classic Stellar ed25519 keypair (custodial). Workers are paid to this address; employers fund
      // their payouts from it.
      userId = randomUUID();
      const stellarKeypair = Keypair.random();
      // Encrypt the secret key at rest (AES-256-GCM via MASTER_ENCRYPTION_KEY).
      const encryptedSecret = encryptToString(stellarKeypair.secret());
      await query(
        `INSERT INTO users (id, email, role, stellar_public_key, stellar_secret_key)
         VALUES ($1, $2, $3, $4, $5)`,
        [userId, email, session.role, stellarKeypair.publicKey(), encryptedSecret],
      );
      // An employer's testnet wallet gets Friendbot XLM, awaited so the balance shows on first load. A worker's account
      // is created later, sponsored, the first time they are paid.
      if (session.role === 'enterprise') await fundTestnetEmployer(stellarKeypair.publicKey());
    }

    // Create credential. An existing account keeps the passkeys it has: removing a lost device's is the user's call
    // (DELETE /users/me/passkeys/:id), never a side effect of adding one.
    await query(
      `INSERT INTO user_credentials
         (user_id, credential_id, public_key, counter, transports, aaguid, origin, label)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        userId,
        Buffer.from(registered.id, 'base64url').toString('base64'),
        Buffer.from(registered.publicKey).toString('base64'),
        registered.counter,
        transports,
        aaguid,
        clientOrigin,
        cleanLabel(label),
      ],
    );
    // A passkey is a way into the account, so the account's owner is told when one is added.
    if (addsPasskey) {
      await notify({
        userId, type: 'passkey_added', title: 'New passkey added',
        body: `A passkey${cleanLabel(label) ? ` named "${cleanLabel(label)}"` : ''} was added to your account. If this wasn't you, remove it in your profile and contact support.`,
      });
    }

    // Note: workers use their classic Stellar account (created above) for payments.
    // No Soroban SmartWallet deployment — that path was removed.

    // Link an invited worker to their employer in the SAME request that
    // creates the account, rather than depending on a separate follow-up
    // call from the browser after registration — that call can be lost to a
    // dropped connection, tab close, etc., leaving the invite stuck pending
    // and the worker registered but never linked, with no retry.
    let inviteLinked: boolean | undefined;
    if (inviteToken && session.role === 'worker') {
      try {
        inviteLinked = await acceptWorkerInvite(inviteToken, userId);
        if (!inviteLinked) logger.warn('register/finish: invite token invalid/expired', { email, inviteToken });
      } catch (err) {
        inviteLinked = false;
        logger.error('register/finish: invite acceptance failed', { email, error: String(err) });
      }
    }

    // Same atomic-linking principle as the worker invite above, for joining
    // an existing company as a teammate.
    let companyInviteLinked: boolean | undefined;
    let companyInviteError: string | undefined;
    if (companyInviteToken && session.role === 'enterprise') {
      try {
        const result = await acceptCompanyInvite(companyInviteToken, userId, companyInviteDeps);
        companyInviteLinked = result === 'accepted';
        if (result === 'already_member') {
          companyInviteError = 'already_member';
          logger.info('register/finish: company invite skipped, already in a company', { email });
        } else if (result === 'invalid') {
          logger.warn('register/finish: company invite token invalid/expired', { email, companyInviteToken });
        }
      } catch (err) {
        companyInviteLinked = false;
        logger.error('register/finish: company invite acceptance failed', { email, error: String(err) });
      }
    }

    await deleteKey(`reg:${email}`);

    // The session carries the account's role from the database: an existing user adding a passkey keeps theirs.
    res.status(201).json({
      ...(await issueSession(req, res, userId)),
      ...(inviteLinked !== undefined ? { inviteLinked } : {}),
      ...(companyInviteLinked !== undefined ? { companyInviteLinked } : {}),
      ...(companyInviteError !== undefined ? { companyInviteError } : {}),
    });
  } catch (err) {
    if (isUniqueViolation(err)) return res.status(409).json({ error: 'Email already registered' });
    throw err;
  }
};

registerAuthRoute(router, 'register/finish', registerFinishHandler);

export default router;
