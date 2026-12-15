/**
 * The payout engine: one payout from a company to a worker (idempotent, write-ahead, settled by the watchdog) and
 * batches of them. The HTTP routes in routes/payouts.ts and the payroll scheduler both call it; it has no routes of
 * its own.
 */
import * as stellar from './stellar.js';
import crypto from 'crypto';
import axios from 'axios';
import { isUniqueViolation, notify, query } from '@funti3r/database';
import { AppError, createLogger, decryptFromString, ExternalServiceError, forwardedHeaders, retryRead } from '@funti3r/shared-utils';
import { Asset } from '@stellar/stellar-sdk';
import { formatAmount, sumAmounts, toStroops } from './amounts.js';
import { audit } from './audit.js';
import { ComplianceBlockedError } from './clearance.js';
import { companyWorkerIds, isCompanyWorker, NOT_ON_TEAM, ownerCompanyId } from './company.js';
import { getCurrency, isSupportedCurrency } from './currencies.js';
import { amountToUsd, getXlmUsd, StaleRatesError, usdToCurrencyRate } from './fx.js';
import { payoutsTotal } from './metrics.js';
import { notifyPaymentSettled } from './paymentNotifications.js';
import { batchVerdict, isMoneyMoved } from './paymentStatus.js';
import { activateWorkerAccount } from './workerAccounts.js';

const logger = createLogger('PaymentService');
const COMPLIANCE_SERVICE_URL = process.env.COMPLIANCE_SERVICE_URL || 'http://localhost:3003';

// ── Compliance guard ──────────────────────────────────────────────────────────

export async function requireCompliance(workerId: string): Promise<void> {
  try {
    const resp = await retryRead(() => axios.get(`${COMPLIANCE_SERVICE_URL}/${workerId}/status`, {
      timeout: 5000,
      headers: forwardedHeaders(),
    }));
    if (resp.data.status !== 'verified') {
      throw new ComplianceBlockedError('Worker KYC not verified');
    }
  } catch (err: unknown) {
    if (err instanceof ComplianceBlockedError) throw err;
    // Compliance service unreachable — fail safe
    logger.error('Compliance check failed — blocking payout', { workerId, error: err instanceof Error ? err.message : String(err) });
    throw new ExternalServiceError('Compliance', 'Compliance service unavailable', 'compliance_unavailable', { cause: err });
  }
}

// ── Payouts ───────────────────────────────────────────────────────────────────

export interface PayoutResult {
  paymentId?: string;
  /** The answer to a repeated request with the same idempotency key: nothing new happened, so nothing new is recorded. */
  replayed?: boolean;
  workerId: string;
  amount: number;
  currency: string;
  /** 'submitted': sent to Stellar without a verdict; the watchdog settles it from the chain (scheduler.ts). */
  status: 'completed' | 'pending_claim' | 'submitted' | 'failed';
  stellarTxHash?: string;
  sourceAmountXlm?: string;
  error?: string;
  /** Set for idempotency conflicts/mismatches so the route can return the right HTTP code. */
  httpStatus?: number;
}

/** sha256 of the fields that define "the same logical payout request". */
export function payoutPayloadHash(workerId: string, amountNum: number, asset: string): string {
  return crypto.createHash('sha256').update(JSON.stringify({ workerId, amountNum, asset })).digest('hex');
}

/**
 * Execute a single payout from an enterprise to a worker. Used by both the
 * single (/payouts) and batch (/payouts/batch) endpoints. Never throws — returns
 * a structured result so a batch can continue past individual failures.
 *
 * `asset` is any supported currency code. XLM is paid directly; USDC and local
 * currencies (NGN/KES/…) are delivered as an EXACT amount via a strict-receive
 * path payment funded from the enterprise's XLM (auto-creating the worker's
 * trustline first). `sourceSecret` is the DECRYPTED enterprise secret.
 */
async function executePayoutInner(opts: {
  enterpriseId: string;
  sourceSecret: string;
  workerId: string;
  amountNum: number;
  asset: string;
  memo?: string;
  batchId?: string | null;
  idempotencyKey?: string;
  /** Pre-resolved by a batch caller so N items don't each redo a compliance
   *  HTTP round-trip and a worker SELECT inside the sequential Stellar loop —
   *  when omitted (the single-payout path), executePayout resolves both itself.
   *  complianceError, when set, is the exact error to fail this item with
   *  (mirrors requireCompliance's two distinct messages: not-verified vs.
   *  compliance-service-unavailable) — undefined means verified. */
  precomputed?: {
    /** Whether the payee is an active worker of the paying company. */
    onTeam: boolean;
    complianceError?: string;
    worker: {
      stellar_public_key?: string; stellar_secret_key?: string; email?: string;
    } | undefined;
  };
}): Promise<PayoutResult> {
  const { enterpriseId, sourceSecret, workerId, amountNum, asset, memo, batchId, idempotencyKey, precomputed } = opts;
  const base: PayoutResult = { workerId, amount: amountNum, currency: asset, status: 'failed' };

  // Stellar holds 7 decimal places: an amount below one stroop would be sent as zero and fail on the network.
  if (!(amountNum > 0) || toStroops(formatAmount(amountNum)) <= 0n) {
    return { ...base, error: 'The amount is too small to send', httpStatus: 400 };
  }

  const def = getCurrency(asset);
  if (!def) return { ...base, error: `Unsupported currency: ${asset}` };
  if (def.kind !== 'native' && !def.issuer) {
    return { ...base, error: `Issuer not configured for ${asset}` };
  }

  // ── Idempotency ────────────────────────────────────────────────────────────
  // The routes require a key (schemas.ts): a replayed request (double-click, client retry) short-circuits instead of
  // submitting a second real Stellar payment. Internal callers without one (none today) get no replay protection.
  const payloadHash = payoutPayloadHash(workerId, amountNum, asset);
  let resumingPaymentId: string | undefined;

  if (idempotencyKey) {
    const existing = await query(
      `SELECT id, status, payload_hash, stellar_tx_hash, fee_paid_xlm
         FROM payments WHERE enterprise_id = $1 AND idempotency_key = $2`,
      [enterpriseId, idempotencyKey],
    );
    const row = existing.rows[0];
    if (row) {
      if (row.payload_hash !== payloadHash) {
        return { ...base, error: 'Idempotency key already used for a different payment request', httpStatus: 422 };
      }
      if (isMoneyMoved(row.status)) {
        return {
          ...base, paymentId: row.id, status: row.status, stellarTxHash: row.stellar_tx_hash ?? undefined,
          ...(row.fee_paid_xlm ? { sourceAmountXlm: row.fee_paid_xlm } : {}),
          replayed: true,
        };
      }
      if (row.status === 'failed') {
        // Legitimate retry — atomic compare-and-swap, not check-then-update, so two
        // concurrent retries can't both resurrect the same row and double-submit.
        const cas = await query(
          `UPDATE payments SET status = 'initiated', failure_reason = NULL, stellar_tx_hash = NULL, tx_max_time = NULL, updated_at = NOW()
             WHERE id = $1 AND status = 'failed' RETURNING id`,
          [row.id],
        );
        if (cas.rows.length === 0) {
          return { ...base, error: 'Payment with this idempotency key is already being processed', httpStatus: 409 };
        }
        resumingPaymentId = row.id;
      } else {
        // 'initiated', or any other CHECK-legal-but-unused status — treat as in-flight.
        return { ...base, error: 'Payment with this idempotency key is already being processed', httpStatus: 409 };
      }
    }
  }

  // Only the paying company's own workers are payees (also enforced for escrows and schedules).
  const onTeam = precomputed
    ? precomputed.onTeam
    : await isCompanyWorker(await ownerCompanyId(enterpriseId), workerId);
  if (!onTeam) return { ...base, error: NOT_ON_TEAM, httpStatus: 403 };

  // KYC gate (auto-approves on testnet).
  if (precomputed) {
    if (precomputed.complianceError) {
      return { ...base, error: precomputed.complianceError };
    }
  } else {
    try {
      await requireCompliance(workerId);
    } catch (err) {
      return { ...base, error: err instanceof Error ? err.message : String(err) };
    }
  }

  // Worker destination (+ secret for trustline setup on issued assets). A closed account's key is destroyed, so
  // nothing sent to it could ever be spent: it is not a payee (here, in the batch prefetch and in escrow create).
  const workerRow = precomputed
    ? precomputed.worker
    : (await query("SELECT stellar_public_key, stellar_secret_key, email FROM users WHERE id = $1 AND status IS DISTINCT FROM 'closed'", [workerId])).rows[0];
  const destination: string | undefined = workerRow?.stellar_public_key;
  const workerEmail: string = workerRow?.email ?? 'your worker';
  const workerStoredSecret: string | undefined = workerRow?.stellar_secret_key;
  if (!destination) {
    return { ...base, error: 'Worker Stellar account not found' };
  }

  // Record as initiated (linked to the batch when present), unless we're
  // resuming a previously-failed row under the same idempotency key.
  let paymentId: string;
  if (resumingPaymentId) {
    paymentId = resumingPaymentId;
  } else {
    try {
      // Recorded under a share lock on the payee's user row, and only while they are not closed: closing an account
      // (user-service) holds that row's exclusive lock while it checks nothing is on its way, then destroys the key.
      // So this payout either commits first and that check sees it, or waits and is refused. Money sent to a closed
      // account could never be spent.
      const ins = await query(
        `INSERT INTO payments (enterprise_id, worker_id, amount, currency, status, stellar_destination, description, batch_id, idempotency_key, payload_hash)
           SELECT $1::uuid, u.id, $3::numeric, $4, 'initiated', $5, $6, $7::uuid, $8, $9
             FROM users u
            WHERE u.id = $2::uuid AND u.status IS DISTINCT FROM 'closed'
              FOR SHARE OF u
         RETURNING id`,
        [enterpriseId, workerId, amountNum, asset, destination, memo ?? null, batchId ?? null, idempotencyKey ?? null, idempotencyKey ? payloadHash : null],
      );
      if (ins.rows.length === 0) return { ...base, error: 'Worker Stellar account not found' };
      paymentId = ins.rows[0].id;
    } catch (err) {
      if (isUniqueViolation(err) && idempotencyKey) {
        // Lost the insert race to a concurrent identical request — re-fetch and
        // report the same conflict a slightly-later lookup would have found.
        return { ...base, error: 'Payment with this idempotency key is already being processed', httpStatus: 409 };
      }
      logger.error('Failed to record payment', { error: String(err) });
      return { ...base, error: 'Failed to record payment' };
    }
  }

  // Write-ahead: each transaction's hash and time bound are stored just before it is submitted, and only while the
  // row is still 'initiated'. Whatever happens next (a crash, a timeout, a lost database write), the watchdog knows
  // which transaction to look up and when the chain's answer is final; and a row the watchdog has already settled
  // can never be submitted for again.
  const recordIntent: stellar.OnSigned = async (hash, maxTime) => {
    const r = await query(
      `UPDATE payments SET stellar_tx_hash = $1, tx_max_time = $2, updated_at = NOW()
        WHERE id = $3 AND status = 'initiated' RETURNING id`,
      [hash, maxTime, paymentId],
    );
    if (r.rows.length === 0) throw new AppError(409, 'This payment is no longer pending', 'payment_not_pending');
  };

  // Submit to Stellar.
  const memoHash = crypto.createHash('sha256').update(paymentId).digest();
  let txHash: string;
  let feePaidXlm: string | null = null;
  let claimableXlm: string | null = null;
  let paymentStatus: 'completed' | 'pending_claim' = 'completed';
  try {
    // The worker's account is created on first need, every reserve paid by the platform sponsor: they need no XLM.
    const workerSecret = workerStoredSecret ? decryptFromString(workerStoredSecret) : null;
    if (workerSecret) await activateWorkerAccount(workerSecret);

    if (def.kind === 'native') {
      // Direct native XLM payment.
      txHash = await stellar.sendPayment(sourceSecret, destination, formatAmount(amountNum), 'XLM', undefined, memoHash, recordIntent);
    } else {
      // Issued asset (USDC or local currency): the worker needs a trustline to it (sponsored when they hold no XLM).
      if (workerSecret) await stellar.ensureTrustline(workerSecret, def.code, def.issuer!);

      try {
        if (await stellar.holdsAsset(sourceSecret, def.code, def.issuer!, formatAmount(amountNum))) {
          // The company already holds the asset (it deposited USDC): pay it as is, no DEX and no XLM price exposure.
          // A company with no spare XLM has its fee paid by the sponsor (stellar.feeEnvelope).
          txHash = await stellar.sendPayment(
            sourceSecret, destination, formatAmount(amountNum), def.code, def.issuer, memoHash, recordIntent,
          );
        } else {
          const result = await stellar.payExactWithXlm(
            sourceSecret, destination, def.code, def.issuer!, formatAmount(amountNum), 0.05, memoHash, { onSigned: recordIntent },
          );
          txHash = result.hash;
          // Despite the column name, payments.fee_paid_xlm holds the TOTAL XLM the
          // enterprise spent to fund this payout (the discovery-time path quote),
          // not the network fee.
          feePaidXlm = result.sourceAmountXlm;
        }
      } catch (pathErr) {
        // If the destination lacks a trustline (op_no_trust / op_no_destination),
        // fall back to a claimable XLM balance the worker can claim when ready.
        // Horizon refused the path payment outright, so nothing landed; its stored hash is replaced below.
        const ops = pathErr instanceof stellar.HorizonRejectedError ? pathErr.resultCodes.operations ?? [] : [];
        const isNoTrust = ops.includes('op_no_trust') || ops.includes('op_no_destination');
        if (!isNoTrust) throw pathErr;

        // The claimable balance is XLM, but amountNum is denominated in `asset`
        // (e.g. NGN) — convert to the equivalent XLM so the worker gets the same
        // value, not the same number.
        const [usdValue, xlmUsd] = await Promise.all([
          amountToUsd(asset, amountNum),
          getXlmUsd(),
        ]);
        const xlmEquivalent = usdValue > 0 && xlmUsd > 0 ? (usdValue / xlmUsd).toFixed(7) : '0';
        if (Number(xlmEquivalent) <= 0) {
          throw new StaleRatesError(`The XLM price needed to hold ${amountNum} ${asset} for the worker`);
        }
        claimableXlm = xlmEquivalent;

        logger.warn('Destination lacks trustline — creating claimable XLM balance', {
          paymentId, workerId, asset, amountLocal: amountNum, claimableXlm,
        });

        txHash = await stellar.createClaimableBalance(
          sourceSecret,
          destination,
          Asset.native(),
          claimableXlm,
          memoHash,
          recordIntent,
        );
        paymentStatus = 'pending_claim';
      }
    }
  } catch (err) {
    if (err instanceof stellar.SubmitOutcomeUnknownError) {
      // Not a failure: the transaction may still land, and a 'failed' row would let a same-key retry pay twice.
      // 'submitted' makes retries answer 409 until the watchdog has read the outcome off the chain.
      await query(`UPDATE payments SET status = 'submitted', updated_at = NOW() WHERE id = $1 AND status = 'initiated'`, [paymentId]);
      logger.warn('Payment submitted without a verdict; awaiting on-chain confirmation', { paymentId, txHash: err.txHash, error: err.message });
      return { ...base, paymentId, status: 'submitted', httpStatus: 202 };
    }
    // Everything that reaches here means nothing was paid: Horizon refused the transaction, or the error came before
    // anything was submitted.
    const detail = err instanceof stellar.HorizonRejectedError
      ? JSON.stringify(err.resultCodes)
      : (err instanceof Error ? err.message : String(err));
    await query(
      `UPDATE payments SET status = 'failed', failure_reason = $1, failed_at = NOW(), updated_at = NOW()
        WHERE id = $2 AND status = 'initiated'`,
      [detail, paymentId],
    );
    logger.error('Stellar payment failed', { paymentId, detail });

    await notify({
      userId: enterpriseId, type: 'payment_failed', title: 'Payment failed',
      body: `Payment of ${amountNum} ${asset} to ${workerEmail} failed: ${detail.slice(0, 120)}`,
      entityType: 'payment', entityId: paymentId,
    });

    // The full detail is stored and logged above; the caller gets it only when it is safe to show: Horizon's result
    // codes and our own client-facing messages are, anything else (a SQL or network error) is not.
    const clientError = err instanceof stellar.HorizonRejectedError ? detail
      : err instanceof AppError ? err.message
      : 'The payment could not be completed';
    return { ...base, paymentId, error: clientError };
  }

  // The money has moved. Nothing from here on may record this payment as failed: if the write below is lost, the row
  // keeps its stored hash and the watchdog settles it from the chain once the time bound has passed.
  try {
    const settled = await query(
      `UPDATE payments
          SET status = $1::text, stellar_tx_hash = $2, fee_paid_xlm = $3,
              completed_at = CASE WHEN $1::text = 'completed' THEN NOW() ELSE NULL END,
              updated_at = NOW()
        WHERE id = $4 AND status IN ('initiated', 'submitted') RETURNING id`,
      [paymentStatus, txHash, feePaidXlm, paymentId],
    );
    if (settled.rows.length === 0) logger.warn('Payment was already settled elsewhere', { paymentId, txHash });
  } catch (err) {
    logger.error('Payment landed but could not be recorded; the watchdog will settle it from the chain', { paymentId, txHash, error: String(err) });
    return { ...base, paymentId, status: 'submitted', stellarTxHash: txHash, httpStatus: 202 };
  }
  logger.info('Payment settled', { paymentId, txHash, status: paymentStatus, amount: amountNum, currency: asset, workerId });

  await notifyPaymentSettled({ paymentId, enterpriseId, workerId, workerEmail, amount: amountNum, asset, status: paymentStatus, claimableXlm });

  return { ...base, paymentId, status: paymentStatus, stellarTxHash: txHash, ...(feePaidXlm ? { sourceAmountXlm: feePaidXlm } : {}) };
}

/** Validate currency + load/decrypt the enterprise secret. Returns an error string or the secret. */
export async function resolveEnterpriseSecret(enterpriseId: string): Promise<{ secret?: string; error?: string }> {
  const entRes = await query('SELECT stellar_secret_key FROM users WHERE id = $1', [enterpriseId]);
  const stored: string | undefined = entRes.rows[0]?.stellar_secret_key;
  if (!stored) return { error: 'Enterprise Stellar account is not set up' };
  return { secret: decryptFromString(stored) };
}

/** Runs a payout and counts how it ended, so failed payouts show up on a dashboard and in alerts. */
export async function executePayout(opts: Parameters<typeof executePayoutInner>[0]): Promise<PayoutResult> {
  const result = await executePayoutInner(opts);
  if (result.replayed) return result;
  payoutsTotal.inc({ status: result.status });
  if (result.paymentId) {
    await audit({
      actorId: opts.enterpriseId, actorRole: 'enterprise', action: `payout.${result.status}`, entityType: 'payment', entityId: result.paymentId,
      detail: { workerId: opts.workerId, amount: result.amount, currency: result.currency, ...(result.stellarTxHash && { txHash: result.stellarTxHash }), ...(result.error && { error: result.error.slice(0, 200) }) },
    });
  }
  return result;
}

export interface BatchItem { workerId: string; amountUsd: number; memo?: string }

const reply = (httpStatus: number, body: Record<string, unknown>): { httpStatus: number; body: Record<string, unknown> } => ({ httpStatus, body });

/**
 * Runs a validated batch for an enterprise and returns the HTTP answer. Shared by POST /payouts/batch and the payroll
 * scheduler, which calls it in-process: no HTTP timeout can then record a still-running batch as failed.
 */
export async function runBatchPayout(
  enterpriseId: string,
  normalized: BatchItem[],
  idempotencyKey?: string,
): Promise<{ httpStatus: number; body: Record<string, unknown> }> {
  const { secret, error } = await resolveEnterpriseSecret(enterpriseId);
  if (error) return reply(400, { error });

  const totalRequested = sumAmounts(normalized.map((i) => i.amountUsd));

  // ── Idempotency ────────────────────────────────────────────────────────────
  // Deliberately no item-level auto-resume of partial/failed batches — an
  // enterprise that wants to pay a failed subset submits a NEW batch (new key)
  // with just those workers. Keeps replay semantics simple and unambiguous.
  const batchPayloadHash = crypto.createHash('sha256')
    .update(JSON.stringify({ items: normalized }))
    .digest('hex');

  if (idempotencyKey) {
    const existing = await query(
      `SELECT id, status, payload_hash FROM payment_batches WHERE enterprise_id = $1 AND idempotency_key = $2`,
      [enterpriseId, idempotencyKey],
    );
    const row = existing.rows[0];
    if (row) {
      if (row.payload_hash !== batchPayloadHash) {
        return reply(422, { error: 'Idempotency key already used for a different batch request' });
      }
      if (row.status === 'processing') {
        return reply(409, { error: 'Batch with this idempotency key is already being processed', batchId: row.id });
      }
      // Terminal (completed/partial/failed) — replay from ground truth, no re-execution.
      const cached = await query(
        `SELECT id AS "paymentId", worker_id AS "workerId", amount, currency, status,
                stellar_tx_hash AS "stellarTxHash", fee_paid_xlm AS "sourceAmountXlm"
           FROM payments WHERE batch_id = $1 ORDER BY created_at`,
        [row.id],
      );
      const v = batchVerdict(cached.rows.map((r) => r.status), normalized.length);
      return reply(v.failedCount === 0 && v.awaitingCount === 0 ? 201 : 207, {
        batchId: row.id, status: row.status, totalRequested,
        completedCount: v.movedCount, failedCount: v.failedCount, submittedCount: v.awaitingCount, pendingClaimCount: v.pendingClaimCount,
        results: cached.rows,
      });
    }
  }

  // Create the batch record.
  let batchId: string;
  try {
    const batchRes = await query(
      `INSERT INTO payment_batches (enterprise_id, total_amount, payment_count, status, idempotency_key, payload_hash, heartbeat_at)
         VALUES ($1, $2, $3, 'processing', $4, $5, NOW()) RETURNING id`,
      [enterpriseId, totalRequested, normalized.length, idempotencyKey ?? null, idempotencyKey ? batchPayloadHash : null],
    );
    batchId = batchRes.rows[0].id as string;
  } catch (err) {
    if (isUniqueViolation(err) && idempotencyKey) {
      return reply(409, { error: 'Batch with this idempotency key is already being processed' });
    }
    throw err;
  }

  // Resolve compliance + worker rows for every item ONCE, up front — the
  // Stellar submission loop below must stay sequential (shared source account
  // → strictly ordered sequence numbers), but neither of these lookups needs
  // to be inside that per-item critical path (was previously one HTTP call to
  // compliance-service and one Postgres SELECT per item, i.e. up to 2×100
  // round-trips for a full batch).
  const workerIds = normalized.map((i) => i.workerId);
  const complianceErrorByWorker: Record<string, string | undefined> = {};
  try {
    // POST, but a read: a status lookup for many workers at once.
    const complianceResp = await retryRead(() => axios.post(
      `${COMPLIANCE_SERVICE_URL}/status/bulk`,
      { userIds: workerIds },
      { timeout: 10000, headers: forwardedHeaders() },
    ));
    const statuses = complianceResp.data?.statuses ?? {};
    for (const id of workerIds) {
      complianceErrorByWorker[id] = statuses[id]?.status === 'verified' ? undefined : 'Worker KYC not verified';
    }
  } catch (err) {
    // Compliance service unreachable — fail safe, block every item (mirrors
    // requireCompliance's own catch-all behavior for the single-payout path).
    logger.error('Bulk compliance check failed — blocking batch', { error: String(err) });
    for (const id of workerIds) complianceErrorByWorker[id] = 'Compliance service unavailable';
  }

  const workersRes = await query(
    "SELECT id, stellar_public_key, stellar_secret_key, email, preferred_currency FROM users WHERE id = ANY($1::uuid[]) AND status IS DISTINCT FROM 'closed'",
    [workerIds],
  );
  const workerById = new Map(workersRes.rows.map((w) => [w.id, w]));
  const team = await companyWorkerIds(await ownerCompanyId(enterpriseId), workerIds);

  // Execute sequentially (shared source account → strictly ordered sequence
  // numbers). Each item resolves its OWN destination currency from the
  // worker's preferred_currency (same USD-mode resolution POST /payouts uses)
  // — a batch is no longer one shared currency for every recipient.
  const results: PayoutResult[] = [];
  for (const item of normalized) {
    const worker = workerById.get(item.workerId);
    const asset = (worker?.preferred_currency || 'USDC').toUpperCase();
    let r: PayoutResult;
    if (!isSupportedCurrency(asset)) {
      r = { workerId: item.workerId, amount: item.amountUsd, currency: 'USD', status: 'failed', error: `Worker preferred currency unsupported: ${asset}` };
    } else {
      try {
        const rate = await usdToCurrencyRate(asset);
        const amountNum = Math.round(item.amountUsd * rate * 1e7) / 1e7;
        r = await executePayout({
          enterpriseId, sourceSecret: secret!, workerId: item.workerId,
          amountNum, asset, memo: item.memo, batchId,
          precomputed: {
            onTeam: team.has(item.workerId),
            complianceError: complianceErrorByWorker[item.workerId],
            worker,
          },
        });
      } catch (err) {
        r = { workerId: item.workerId, amount: item.amountUsd, currency: 'USD', status: 'failed', error: err instanceof Error ? err.message : String(err) };
      }
    }
    results.push(r);
    // Heartbeat: lets the reconciliation watchdog tell "still legitimately
    // running" from "crashed" — without it, a large sequential batch is
    // indistinguishable from a dead one once enough time has passed.
    await query(`UPDATE payment_batches SET heartbeat_at = NOW() WHERE id = $1`, [batchId]);
  }

  const v = batchVerdict(results.map((r) => r.status));

  // Sum USD (not raw amounts, which can be in different currencies per item). A claimable balance moved money too.
  const movedUsdTotal = sumAmounts(normalized.filter((_, i) => isMoneyMoved(results[i].status)).map((item) => item.amountUsd));
  // Items that failed a check before anything was sent have no payments row; keep why on the batch, or the reason is
  // gone once this request answers.
  const unsent = normalized
    .map((item, i) => ({ item, r: results[i] }))
    .filter(({ r }) => r.status === 'failed' && !r.paymentId)
    .map(({ item, r }) => ({ workerId: item.workerId, amountUsd: item.amountUsd, reason: r.error ?? 'Not sent' }));
  // With payments still awaiting their on-chain verdict the batch stays 'processing'; the watchdog finalizes it once
  // they are settled (scheduler.ts).
  await query(
    `UPDATE payment_batches SET status = $1, total_amount = $2, unsent = $4::jsonb, updated_at = NOW() WHERE id = $3`,
    [v.status, movedUsdTotal, batchId, JSON.stringify(unsent)],
  );

  logger.info('Batch payout finished', { batchId, status: v.status, moved: v.movedCount, failed: v.failedCount, submitted: v.awaitingCount });
  return reply(v.failedCount === 0 && v.awaitingCount === 0 ? 201 : 207, {
    batchId,
    status: v.status,
    totalRequested,
    completedCount: v.movedCount,
    failedCount: v.failedCount,
    submittedCount: v.awaitingCount,
    pendingClaimCount: v.pendingClaimCount,
    results,
  });
}
