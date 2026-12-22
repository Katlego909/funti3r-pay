import { Router } from 'express';
import type { Horizon } from '@stellar/stellar-sdk';
import type { Router as RouterType } from 'express';
import * as stellar from '../lib/stellar.js';
import { query } from '@funti3r/database';
import { createLogger, decryptFromString, NotFoundError, stellarNetwork } from '@funti3r/shared-utils';
import { closureBlockers } from '../lib/accountClosure.js';
import { getCurrency } from '../lib/currencies.js';
import { isCompanyWorker, resolveCompanyContext, resolveCompanyContextOrSelf } from '../lib/company.js';

const logger = createLogger('PaymentService');
const router: RouterType = Router();

/**
 * A wallet's balances, and whether its account exists on the network: an address is only a keypair until something is
 * sent to it, so a worker who has never been paid has no account yet. Best-effort: any other Horizon trouble reports
 * an empty balance and leaves `activated` out, because we do not know.
 */
async function walletState(address: string): Promise<{ balances: Horizon.HorizonApi.BalanceLine[]; activated?: boolean }> {
  try {
    return { balances: await stellar.getAccountBalance(address), activated: true };
  } catch (err) {
    if ((err as { response?: { status?: number } })?.response?.status === 404) return { balances: [], activated: false };
    logger.warn('Balance lookup failed; returning empty', { address, error: String(err) });
    return { balances: [] };
  }
}

/**
 * GET /wallets/company — the caller's COMPANY wallet (owner/admin/member all
 * see the same one, since custody is per-company, not per-login). Needed
 * because a teammate's own x-user-id never has a wallet of its own to show.
 */
router.get('/company', async (req, res) => {
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;
  if (requesterRole !== 'enterprise' || !requesterId) {
    return res.status(403).json({ error: 'Enterprise role required' });
  }

  const ctx = await resolveCompanyContextOrSelf(requesterId, requesterRole);
  if (!ctx) return res.status(403).json({ error: 'You do not belong to a company' });

  const result = await query('SELECT stellar_public_key FROM users WHERE id = $1', [ctx.ownerUserId]);
  const address = result.rows[0]?.stellar_public_key;
  if (!address) return res.json({ address: null, balances: [] });

  res.json({ address, ...(await walletState(address)) });
});

/**
 * GET /wallets/company/deposit — where and how the company adds money to its wallet. Companies fund in USDC (or XLM)
 * by sending it to the wallet's own address, so no memo is needed. On mainnet nothing creates the account at sign-up,
 * and an address with no account or USDC trustline cannot receive USDC, so this creates it first: sponsored, with the
 * trustline, the platform paying the reserves (as for workers). Idempotent; an account that exists only gets any
 * missing trustline.
 */
router.get('/company/deposit', async (req, res) => {
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;
  if (requesterRole !== 'enterprise' || !requesterId) {
    return res.status(403).json({ error: 'Enterprise role required' });
  }
  const ctx = await resolveCompanyContextOrSelf(requesterId, requesterRole);
  if (!ctx) return res.status(403).json({ error: 'You do not belong to a company' });

  const usdc = getCurrency('USDC');
  if (!usdc?.issuer) return res.status(503).json({ error: 'USDC is not configured' });

  const keys = await query('SELECT stellar_public_key, stellar_secret_key FROM users WHERE id = $1', [ctx.ownerUserId]);
  const { stellar_public_key: address, stellar_secret_key: stored } = keys.rows[0] ?? {};
  if (!address || !stored) return res.status(400).json({ error: 'The company wallet is not set up' });

  await stellar.activateAccount(decryptFromString(stored), [{ code: usdc.code, issuer: usdc.issuer }]);

  let balances: Horizon.HorizonApi.BalanceLine[] = [];
  try {
    balances = await stellar.getAccountBalance(address);
  } catch (balErr) {
    logger.warn('Balance lookup failed; returning empty', { address, error: String(balErr) });
  }
  res.json({
    address,
    network: stellarNetwork().isMainnet ? 'mainnet' : 'testnet',
    assets: [{ code: usdc.code, issuer: usdc.issuer }, { code: 'XLM' }],
    balances,
  });
});

/** What still stops the caller closing their account (see lib/accountClosure.ts). Also asked by user-service. */
router.get('/me/closure-check', async (req, res) => {
  const userId = req.headers['x-user-id'];
  if (typeof userId !== 'string' || !userId) return res.status(401).json({ error: 'Authentication required' });
  res.json({ blockers: await closureBlockers(userId) });
});

router.get('/:userId', async (req, res) => {
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;

  // The owner can view their own wallet; an enterprise account (owner/admin/
  // member) can view a wallet ONLY if it belongs to a worker of their own
  // company (a platform-level 'admin' role, unrelated to company_role,
  // keeps its existing unrestricted bypass — out of scope for this cutover).
  const isOwner = requesterId === req.params.userId;
  let isPrivileged = requesterRole === 'admin';
  if (!isOwner && !isPrivileged && requesterRole === 'enterprise' && requesterId) {
    const ctx = await resolveCompanyContext(requesterId);
    isPrivileged = !!ctx && await isCompanyWorker(ctx.companyId, req.params.userId);
  }
  if (!isOwner && !isPrivileged) {
    return res.status(403).json({ error: 'Not authorized to view this wallet' });
  }

  // Workers use their classic Stellar account stored on the users table.
  const result = await query(
    'SELECT stellar_public_key, role FROM users WHERE id = $1',
    [req.params.userId],
  );
  if (result.rows.length === 0) throw new NotFoundError('User');

  const address = result.rows[0].stellar_public_key;
  if (!address) {
    // No Stellar account yet (e.g. enterprise users) — report zero balance.
    return res.json({ userId: req.params.userId, walletType: 'worker', address: null, balances: [] });
  }

  res.json({ userId: req.params.userId, walletType: 'worker', address, ...(await walletState(address)) });
});

export default router;
