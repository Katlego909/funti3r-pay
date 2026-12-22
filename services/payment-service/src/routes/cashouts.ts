import { Router, Request, Response } from 'express';
import type { Router as RouterType } from 'express';
import { query, recoveryHold } from '@funti3r/database';
import { AppError, createLogger, decryptFromString } from '@funti3r/shared-utils';
import { Memo } from '@stellar/stellar-sdk';
import { HorizonRejectedError, SubmitOutcomeUnknownError, payExactWithXlm, sendPayment, spendableAsset, spendableXlm, type OnSigned, payExactWithAsset, quoteSale, quoteSources } from '../lib/stellar.js';
import { fromStroops } from '../lib/amounts.js';
import { amountToUsd } from '../lib/fx.js';
import { getCurrency, LOCAL_CURRENCY_CODES } from '../lib/currencies.js';
import {
  checkDeposit, createSession, findClaimedTransaction, listTransactions,
  moneygramConfigured, moneygramPublicKey, moneygramSandbox,
} from '../lib/moneygram.js';
import { awaitRampsAcknowledgement } from '../lib/rampsSync.js';
import { ensureCleared } from '../lib/clearance.js';
import { cashoutsTotal } from '../lib/metrics.js';
import { audit } from '../lib/audit.js';

// ── MoneyGram cash-out from the worker's wallet ───────────────────────────────
// 1) POST /cashouts/moneygram/session  opens a MoneyGram widget session. KYC, the amount, the
//    quote and the pickup location all happen inside MoneyGram's widget.
// 2) POST /cashouts/moneygram/deposit  is called when the widget asks for the deposit. The
//    browser's claim is checked against MoneyGram's own record before we pay.
// What can be cashed out is the wallet's spendable XLM, whichever milestone it came from.

const router: RouterType = Router();
const logger = createLogger('CashoutsRoute');

function requireWorker(req: Request, res: Response): string | null {
  const userId = req.headers['x-user-id'] as string | undefined;
  const role = req.headers['x-user-role'] as string | undefined;
  if (role !== 'worker' || !userId) {
    res.status(403).json({ error: 'Worker role required' });
    return null;
  }
  return userId;
}

async function workerPublicKey(workerId: string): Promise<string | undefined> {
  const r = await query(`SELECT stellar_public_key FROM users WHERE id = $1`, [workerId]);
  return r.rows[0]?.stellar_public_key;
}

/** How far above the quote, or above the real exchange rate, a local-currency sale may cost. */
const LOCAL_SLIPPAGE = 0.05;

/** The local currencies the wallet can spend right now. */
async function localHoldings(pub: string): Promise<Array<{ code: string; issuer: string; amount: number }>> {
  const held = await Promise.all(LOCAL_CURRENCY_CODES.map(async (code) => {
    const issuer = getCurrency(code)?.issuer;
    const amount = issuer ? Number(fromStroops(await spendableAsset(pub, code, issuer))) : 0;
    return { code, issuer: issuer ?? '', amount };
  }));
  return held.filter((h) => h.amount > 0);
}

/**
 * Those holdings that have a market into USDC, with the most USDC each can be cashed out for: what the market would
 * pay, and never more than the balance is worth at the real exchange rate.
 */
async function sellableLocal(held: Array<{ code: string; issuer: string; amount: number }>): Promise<Array<{ code: string; amount: number; maxUsdc: number }>> {
  const usdc = getCurrency('USDC');
  if (!usdc?.issuer) return [];
  const quoted = await Promise.all(held.map(async (h) => {
    const [market, worth] = await Promise.all([
      quoteSale(h, h.amount.toFixed(7), { code: usdc.code, issuer: usdc.issuer! }),
      amountToUsd(h.code, h.amount),
    ]);
    // The market figure is held back by the slippage allowance, so it is one the sale can actually deliver.
    return { code: h.code, amount: h.amount, maxUsdc: Math.floor(Math.min(market / (1 + LOCAL_SLIPPAGE), worth) * 1e7) / 1e7 };
  }));
  return quoted.filter((q) => q.maxUsdc > 0);
}

/**
 * The local currency to sell for `amount` USDC, when XLM cannot cover it. Undefined leaves the payment to XLM. A wallet
 * that holds local currency is refused here when none of it covers the amount: the amount is more than the balance is
 * worth, or the market wants well over the real exchange rate for it.
 */
async function localSource(pub: string, amount: string, maxXlm: number): Promise<{ code: string; issuer: string; max: string } | undefined> {
  const usdc = getCurrency('USDC');
  const held = await localHoldings(pub);
  if (!usdc?.issuer || !held.length) return undefined;
  const quotes = await quoteSources(pub, usdc.code, usdc.issuer, amount);
  if (quotes.some((q) => q.code === 'XLM' && q.cost <= maxXlm)) return undefined;
  let worthMost = 0;
  for (const h of held) {
    const worth = await amountToUsd(h.code, h.amount);
    worthMost = Math.max(worthMost, worth);
    const quote = quotes.find((q) => q.code === h.code && q.issuer === h.issuer);
    if (Number(amount) > worth || !quote) continue;
    const fairCost = (h.amount / worth) * Number(amount);
    const max = Math.min(h.amount, quote.cost * (1 + LOCAL_SLIPPAGE), fairCost * (1 + LOCAL_SLIPPAGE));
    if (quote.cost <= max) return { code: h.code, issuer: h.issuer, max: max.toFixed(7) };
  }
  if (Number(amount) > worthMost) {
    throw new AppError(422, `${amount} USDC is above the ${worthMost.toFixed(2)} USDC limit: that is what your balance is worth`, 'exceeds_send_max');
  }
  throw new AppError(422, 'Your balance cannot be converted at a fair rate right now. Try again later.', 'no_dex_path');
}

/** What a cash-out can spend from the wallet: its USDC as is, and its XLM (converted for any USDC it lacks). */
async function cashoutFunds(pub: string): Promise<{ maxUsdc: number; maxXlm: number }> {
  const usdc = getCurrency('USDC');
  const [usdcStroops, maxXlm] = await Promise.all([
    usdc?.issuer ? spendableAsset(pub, usdc.code, usdc.issuer) : Promise.resolve(0n),
    spendableXlm(pub),
  ]);
  return { maxUsdc: Number(fromStroops(usdcStroops)), maxXlm };
}

router.post('/moneygram/session', recoveryHold(), async (req, res) => {
  const workerId = requireWorker(req, res);
  if (!workerId) return;
  if (!moneygramConfigured()) return res.status(400).json({ error: 'MoneyGram cash-out is not configured' });

  const pub = await workerPublicKey(workerId);
  if (!pub) return res.status(400).json({ error: 'Your Stellar account is not set up' });
  const { maxUsdc, maxXlm } = await cashoutFunds(pub);
  const held = await localHoldings(pub);
  const local = await sellableLocal(held);
  if (maxUsdc <= 0 && maxXlm <= 0 && !local.length) {
    const error = held.length
      ? `Your ${held.map((h) => h.code).join(' and ')} cannot be converted to USDC right now. Try again later.`
      : 'There is no balance available to cash out';
    return res.status(409).json({ error });
  }
  await ensureCleared(workerId, pub);

  const session = await createSession({ customerIdentifier: workerId, walletAddress: pub });
  res.json({
    sessionToken: session.sessionToken,
    widgetUrl: session.widgetUrl,
    publicKey: moneygramPublicKey(),
    walletAddress: pub,
    // What the wallet can spare right now. One source funds a cash-out: its USDC as is, else its XLM or one local
    // currency converted for the whole amount.
    maxUsdc,
    maxXlm,
    local,
  });
});

router.post('/moneygram/deposit', recoveryHold(), async (req, res) => {
  const workerId = requireWorker(req, res);
  if (!workerId) return;
  if (!moneygramConfigured()) return res.status(400).json({ error: 'MoneyGram cash-out is not configured' });

  const b = (req.body ?? {}) as { address?: unknown; memo?: unknown; amount?: unknown };
  if (typeof b.address !== 'string' || !b.address || typeof b.memo !== 'string' || !b.memo
    || !['string', 'number'].includes(typeof b.amount) || !Number(b.amount)) {
    return res.status(400).json({ error: 'address, memo and amount are required' });
  }
  const claim = { address: b.address, memo: b.memo, amount: String(b.amount) };

  const pub = await workerPublicKey(workerId);
  if (!pub) return res.status(400).json({ error: 'Your Stellar account is not set up' });
  await ensureCleared(workerId, pub);

  // The browser is not trusted: MoneyGram's own record decides what we pay.
  const record = findClaimedTransaction(await listTransactions(), claim);
  const verdict = checkDeposit(record, { customerIdentifier: workerId, walletAddress: pub, claim });
  if (!verdict.ok) {
    cashoutsTotal.inc({ outcome: 'rejected' });
    return res.status(409).json({ error: verdict.reason, code: 'deposit_rejected' });
  }
  const tx = verdict.tx;

  // Idempotent: a repeated request after we already paid returns the same payment.
  const existing = await query(`SELECT worker_id, settlement_hash FROM cashouts WHERE mg_tx_id = $1`, [tx.id]);
  const prior = existing.rows[0];
  if (prior && prior.worker_id === workerId && prior.settlement_hash) {
    return res.json({ txHash: prior.settlement_hash, alreadyPaid: true });
  }

  const { maxUsdc, maxXlm } = await cashoutFunds(pub);
  if (maxUsdc <= 0 && maxXlm <= 0 && !(await localHoldings(pub)).length) {
    return res.status(409).json({ error: 'There is no balance available to cash out' });
  }

  // Take the cash-out. The unique MoneyGram transaction id means a forged or replayed request
  // can never pay one transaction twice. Only our own attempt that signed nothing can be taken again: a failed one,
  // or one cut off before signing (a crash). Two attempts racing for the same row are settled by recordIntent below,
  // which lets exactly one of them store a transaction and submit it.
  const taken = await query(
    `INSERT INTO cashouts (worker_id, mg_tx_id) VALUES ($1, $2)
       ON CONFLICT (mg_tx_id) DO UPDATE SET status = 'pending', error = NULL
         WHERE cashouts.worker_id = $1 AND cashouts.status IN ('failed', 'pending') AND cashouts.settlement_hash IS NULL
       RETURNING id`,
    [workerId, tx.id],
  );
  if (!taken.rows.length) return res.status(409).json({ error: 'This MoneyGram transaction was already used', code: 'deposit_rejected' });
  const cashoutId = taken.rows[0].id as string;

  // Write-ahead: the transaction's hash is stored before it is submitted, only if no other attempt stored one first.
  // From then on every retry answers "already paid", and the sweep (lib/rampsSync.ts) reads the chain's answer once
  // the time bound is over, whatever happens to this request.
  let signedHash: string | null = null;
  const recordIntent: OnSigned = async (txHash) => {
    const r = await query(
      `UPDATE cashouts SET settlement_hash = $2, settlement_unconfirmed_since = NOW()
          WHERE id = $1 AND status = 'pending' AND settlement_hash IS NULL RETURNING id`,
      [cashoutId, txHash],
    );
    if (!r.rows.length) throw new AppError(409, 'This MoneyGram transaction is already being paid', 'deposit_rejected');
    signedHash = txHash;
  };

  const stored = (await query(`SELECT stellar_secret_key FROM users WHERE id = $1`, [workerId])).rows[0]?.stellar_secret_key;
  let hash: string;
  let spentXlm: string | null = null;
  let sold: { currency: string; amount: string } | null = null;
  try {
    const usdc = getCurrency('USDC');
    if (!stored || !usdc?.issuer) throw new Error('USDC is not configured for this account');
    const secret = decryptFromString(stored);
    const local = maxUsdc >= Number(claim.amount) ? undefined : await localSource(pub, claim.amount, maxXlm);
    if (maxUsdc >= Number(claim.amount)) {
      // The wallet already holds the USDC (from a USDC payout or escrow): send it as is, nothing to convert.
      hash = await sendPayment(secret, tx.depositAddress!, claim.amount, usdc.code, usdc.issuer, Memo.id(tx.depositMemo!), recordIntent);
    } else if (local) {
      // Strict-receive again, selling the local currency: MoneyGram gets exactly its USDC, or nothing moves.
      const { hash: paidHash, sourceAmount } = await payExactWithAsset(
        secret, local, tx.depositAddress!, usdc.code, usdc.issuer, claim.amount,
        { memo: Memo.id(tx.depositMemo!), onSigned: recordIntent },
      );
      hash = paidHash;
      sold = { currency: local.code, amount: sourceAmount };
    } else {
      // Strict-receive: MoneyGram gets exactly the USDC it asked for, delivered straight to its
      // deposit address with its memo. sendMax is the wallet's spendable XLM, so the network itself
      // refuses to let this cash-out spend more than the wallet can spare.
      ({ hash, sourceAmountXlm: spentXlm } = await payExactWithXlm(
        secret, tx.depositAddress!, usdc.code, usdc.issuer, claim.amount, 0, undefined,
        { sendMaxXlm: maxXlm.toFixed(7), memo: Memo.id(tx.depositMemo!), onSigned: recordIntent },
      ));
    }
  } catch (err) {
    if (err instanceof SubmitOutcomeUnknownError) {
      // Not a failure: the payment may still land. Its hash is already stored (recordIntent), so every retry answers
      // "already paid" instead of paying MoneyGram a second time; the scheduled sweep reads the chain's answer once
      // the time bound is over (lib/rampsSync.ts) and fails the cash-out, retryable, only if it never landed.
      logger.warn('MoneyGram deposit submitted without a verdict; awaiting on-chain confirmation', { cashoutId, txHash: err.txHash });
      cashoutsTotal.inc({ outcome: 'submitted' });
      await audit({ actorId: workerId, actorRole: 'worker', action: 'cashout.submitted', entityType: 'cashout', entityId: cashoutId, detail: { usdc: claim.amount, txHash: err.txHash } });
      return res.status(202).json({ txHash: err.txHash, status: 'submitted' });
    }
    // Horizon's result codes say why (op_underfunded, ...); the client-facing message does not.
    const message = err instanceof HorizonRejectedError ? JSON.stringify(err.resultCodes) : err instanceof Error ? err.message : String(err);
    logger.error('MoneyGram deposit payment failed', { cashoutId, error: message });
    // Nothing was paid: Horizon refused this attempt's transaction, or the error came before submitting. The guard on
    // the hash means only this attempt's own row is failed, never one another attempt has since signed for.
    await query(
      `UPDATE cashouts SET status = 'failed', error = $2, settlement_hash = NULL, settlement_unconfirmed_since = NULL
          WHERE id = $1 AND status = 'pending' AND settlement_hash IS NOT DISTINCT FROM $3`,
      [cashoutId, message.slice(0, 500), signedHash],
    );
    cashoutsTotal.inc({ outcome: 'payment_failed' });
    await audit({ actorId: workerId, actorRole: 'worker', action: 'cashout.payment_failed', entityType: 'cashout', entityId: cashoutId, detail: { error: message.slice(0, 200) } });
    throw err;
  }

  // Confirmed by Horizon: no longer waiting for the chain's answer.
  await query(
    `UPDATE cashouts SET xlm_spent = $3, sold_currency = $4, sold_amount = $5, settlement_unconfirmed_since = NULL
      WHERE id = $1 AND settlement_hash = $2`,
    [cashoutId, hash, spentXlm, sold?.currency ?? null, sold?.amount ?? null],
  );
  // Answer now. MoneyGram takes up to a minute to acknowledge a payment, and the gateway cuts a
  // request off after 30s — waiting here made a successful payment look like a failure to the
  // browser. The acknowledgement is settled in the background (and by the scheduled sweep).
  void awaitRampsAcknowledgement(cashoutId, tx.id).catch((err) =>
    logger.warn('MoneyGram acknowledgement check failed', { cashoutId, error: String(err) }),
  );
  cashoutsTotal.inc({ outcome: 'paid' });
  await audit({ actorId: workerId, actorRole: 'worker', action: 'cashout.paid', entityType: 'cashout', entityId: cashoutId, detail: { usdc: claim.amount, xlmSpent: spentXlm, sold, txHash: hash } });
  res.json({ txHash: hash, status: 'pending' });
});

// ── GET /cashouts — the worker's own cash-out history ─────────────────────────

router.get('/', async (req, res) => {
  const workerId = requireWorker(req, res);
  if (!workerId) return;
  const r = await query(
    `SELECT id, status, mg_status, settlement_hash, xlm_spent, sold_currency, sold_amount, send_usdc, reference_number, destination_country,
              receive_amount, receive_currency, fee, fee_currency, error, created_at, completed_at
         FROM cashouts WHERE worker_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [workerId],
  );
  const sandbox = moneygramSandbox();
  res.json({
    cashouts: r.rows.map((c) => ({
      id: c.id,
      status: c.status,
      mgStatus: c.mg_status ?? null,
      settlementHash: c.settlement_hash ?? null,
      xlmSpent: c.xlm_spent != null ? Number(c.xlm_spent) : null,
      soldCurrency: c.sold_currency ?? null,
      soldAmount: c.sold_amount != null ? Number(c.sold_amount) : null,
      sendUsdc: c.send_usdc ?? null,
      referenceNumber: c.reference_number ?? null,
      destinationCountry: c.destination_country ?? null,
      receiveAmount: c.receive_amount ?? null,
      receiveCurrency: c.receive_currency ?? null,
      fee: c.fee ?? null,
      feeCurrency: c.fee_currency ?? null,
      error: c.error ?? null,
      createdAt: c.created_at,
      completedAt: c.completed_at ?? null,
      sandbox,
    })),
  });
});

export default router;
