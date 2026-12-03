import { Router } from 'express';
import type { Router as RouterType } from 'express';
import { query, recoveryHold } from '@funti3r/database';
import { parseBody } from '@funti3r/shared-utils';
import { canMoveMoney, resolveCompanyContextOrSelf } from '../lib/company.js';
import { isSupportedCurrency, PAYOUT_CURRENCIES } from '../lib/currencies.js';
import { amountToUsd, getUsdRates, getXlmUsd, usdToCurrencyRate } from '../lib/fx.js';
import { executePayout, resolveEnterpriseSecret, runBatchPayout, type BatchItem } from '../lib/payout.js';
import { batchPayoutBody, payoutBody } from '../lib/schemas.js';

const router: RouterType = Router();

/**
 * POST /payouts — single payout from enterprise to worker.
 *
 * Two modes:
 *  - Exact:  { workerId, amount, currency }     → deliver exactly `amount` of `currency`.
 *  - USD:    { workerId, amountUsd }             → employer sends USD; the worker
 *            receives their PREFERRED currency, converted at the live FX rate.
 */
router.post('/', recoveryHold(), async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;
  if (requesterRole !== 'enterprise' || !requesterId) return res.status(403).json({ error: 'Enterprise role required' });
  const ctx = await resolveCompanyContextOrSelf(requesterId, requesterRole);
  if (!ctx) return res.status(403).json({ error: 'You do not belong to a company' });
  if (!canMoveMoney(ctx.companyRole)) return res.status(403).json({ error: 'Only company owners and admins can send payments' });
  const enterpriseId = ctx.ownerUserId;
  // After the permission checks, so someone who may not pay anyone gets a 403 whatever they sent.
  const body = parseBody(payoutBody, req.body, res);
  if (!body) return;
  const { workerId, amount, amountUsd, currency, memo, idempotencyKey } = body;

  // Resolve the destination asset + exact amount.
  let asset: string;
  let amountNum: number;
  let usdAmount: number | undefined;

  try {
    if (amountUsd != null) {
      // USD mode: derive the worker's preferred currency and convert.
      const usd = Number(amountUsd);
      if (!Number.isFinite(usd) || usd <= 0) return res.status(400).json({ error: 'amountUsd must be a positive number' });
      const wkr = await query('SELECT preferred_currency FROM users WHERE id = $1', [workerId]);
      asset = (wkr.rows[0]?.preferred_currency || 'USDC').toUpperCase();
      if (!isSupportedCurrency(asset)) return res.status(400).json({ error: `Worker preferred currency unsupported: ${asset}` });
      const rate = await usdToCurrencyRate(asset);          // local units per USD
      amountNum = Math.round(usd * rate * 1e7) / 1e7;        // exact local amount (7dp)
      usdAmount = usd;
    } else {
      // Exact mode.
      if (amount == null) return res.status(400).json({ error: 'Provide amountUsd, or amount + currency' });
      amountNum = Number(amount);
      if (!Number.isFinite(amountNum) || amountNum <= 0) return res.status(400).json({ error: 'amount must be a positive number' });
      asset = String(currency || 'XLM').toUpperCase();
      if (!isSupportedCurrency(asset)) return res.status(400).json({ error: `Unsupported currency: ${asset}` });
    }
  } catch (err) {
    return next(err); // input mistakes were answered above; stale FX rates are a 503, anything else a 500
  }

  const { secret, error } = await resolveEnterpriseSecret(enterpriseId);
  if (error) return res.status(400).json({ error });

  const result = await executePayout({ enterpriseId, sourceSecret: secret!, workerId, amountNum, asset, memo, idempotencyKey });

  // pending_claim moved money too (a claimable balance), so it is a success, not an error a client would retry.
  // submitted (202) is in flight: the client keeps its idempotency key and the payment settles on its own.
  if (result.status !== 'failed') {
    return res.status(result.status === 'submitted' ? 202 : 201).json({
      paymentId: result.paymentId, status: result.status, currency: result.currency, amount: result.amount,
      ...(usdAmount != null ? { usdAmount } : {}),
      stellarTxHash: result.stellarTxHash, ...(result.sourceAmountXlm ? { sourceAmountXlm: result.sourceAmountXlm } : {}),
    });
  }
  const code = result.httpStatus ?? (/not found/i.test(result.error ?? '') ? 404 : /kyc/i.test(result.error ?? '') ? 403 : 502);
  return res.status(code).json({ paymentId: result.paymentId, status: 'failed', error: result.error });
});

/**
 * POST /payouts/batch — pay many workers in one request.
 * Body: { items: [{ workerId, amountUsd, memo? }] }
 * Each worker is paid in THEIR OWN preferred_currency, converted from
 * amountUsd at the live FX rate — same USD-mode behavior as POST /payouts,
 * just per-item. Payments execute sequentially (one Stellar source account →
 * one sequence number), but each item's destination currency is independent.
 */
router.post('/batch', recoveryHold(), async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;
  if (requesterRole !== 'enterprise' || !requesterId) return res.status(403).json({ error: 'Enterprise role required' });
  const ctx = await resolveCompanyContextOrSelf(requesterId, requesterRole);
  if (!ctx) return res.status(403).json({ error: 'You do not belong to a company' });
  if (!canMoveMoney(ctx.companyRole)) return res.status(403).json({ error: 'Only company owners and admins can send payments' });
  const enterpriseId = ctx.ownerUserId;

  const body = parseBody(batchPayoutBody, req.body, res);
  if (!body) return;
  const { items, idempotencyKey } = body;
  // The schema has checked every item (1-100 of them, each a real id and a positive amount). Each worker receives
  // their own preferred currency, resolved per item. The fixed field order keeps the idempotency payload hash stable.
  const normalized: BatchItem[] = items.map((it) => ({ workerId: it.workerId, amountUsd: it.amountUsd, memo: it.memo }));

  try {
    const r = await runBatchPayout(enterpriseId, normalized, idempotencyKey);
    res.status(r.httpStatus).json(r.body);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payouts — list payments for an enterprise or worker.
 */
router.get('/', async (req, res, next) => {
  const { workerId, status, limit = '20', offset = '0' } = req.query;
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;

  // Scope strictly to the requester's company: an enterprise sees its
  // company's payments (optionally filtered by a specific worker); a worker
  // sees only their own.
  if ((requesterRole !== 'enterprise' && requesterRole !== 'worker') || !requesterId) {
    return res.status(403).json({ error: 'Not authorized' });
  }

  try {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let idx = 1;

    if (requesterRole === 'enterprise') {
      const ctx = await resolveCompanyContextOrSelf(requesterId, requesterRole);
      if (!ctx) return res.status(403).json({ error: 'You do not belong to a company' });
      conditions.push(`enterprise_id = $${idx++}`); params.push(ctx.ownerUserId);
      if (workerId) { conditions.push(`worker_id = $${idx++}`); params.push(workerId); }
    } else {
      conditions.push(`worker_id = $${idx++}`); params.push(requesterId);
    }
    if (status) { conditions.push(`status = $${idx++}`); params.push(status); }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(Number(limit), Number(offset));

    const result = await query(
      `SELECT id, enterprise_id, worker_id, amount, currency, status, rail, provider_reference,
              stellar_tx_hash, failure_reason, created_at, updated_at,
              (SELECT company_name FROM enterprises e WHERE e.user_id = payments.enterprise_id) AS company_name
         FROM payments
         ${where}
         ORDER BY created_at DESC
         LIMIT $${idx++} OFFSET $${idx}`,
      params,
    );

    const total = await query(
      `SELECT COUNT(*) AS count FROM payments ${where}`,
      params.slice(0, -2),
    );

    res.json({ payments: result.rows, total: Number(total.rows[0].count) });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payouts/summary — dashboard aggregate stats.
 */
router.get('/summary', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;

  // Enterprises see their company's payments; workers see their own.
  let scope: string;
  let scopeId: string;
  if (requesterRole === 'enterprise' && requesterId) {
    const ctx = await resolveCompanyContextOrSelf(requesterId, requesterRole);
    if (!ctx) return res.status(403).json({ error: 'You do not belong to a company' });
    scope = 'enterprise_id';
    scopeId = ctx.ownerUserId;
  } else if (requesterRole === 'worker' && requesterId) {
    scope = 'worker_id';
    scopeId = requesterId;
  } else {
    return res.status(403).json({ error: 'Not authorized' });
  }

  try {
    const [byStatus, byCurrencyRows] = await Promise.all([
      query(`SELECT status, COUNT(*) AS count FROM payments WHERE ${scope} = $1 GROUP BY status`, [scopeId]),
      // Completed volume per currency — different currencies cannot be summed
      // directly, so we aggregate per currency and convert each to USD.
      query(
        `SELECT currency, COALESCE(SUM(amount), 0) AS vol
           FROM payments WHERE ${scope} = $1 AND status = 'completed' GROUP BY currency`,
        [scopeId],
      ),
    ]);

    const total = byStatus.rows.reduce((s, r) => s + Number(r.count), 0);
    const completed = byStatus.rows.find((r) => r.status === 'completed');
    const successRate = total > 0 ? (Number(completed?.count ?? 0) / total) * 100 : 0;

    // Per-currency completed totals + a single USD-normalized total.
    const byCurrency: Record<string, number> = {};
    let completedVolumeUsd = 0;
    for (const row of byCurrencyRows.rows) {
      const code = String(row.currency);
      const vol = Number(row.vol);
      byCurrency[code] = vol;
      completedVolumeUsd += await amountToUsd(code, vol);
    }

    res.json({
      totalCount: total,
      successRate: Math.round(successRate * 10) / 10,
      byStatus: Object.fromEntries(byStatus.rows.map((r) => [r.status, Number(r.count)])),
      byCurrency,
      completedVolumeUsd: Math.round(completedVolumeUsd * 100) / 100,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payouts/recent — last N payments for dashboard.
 */
router.get('/recent', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;
  const limit = Math.min(Number(req.query.limit ?? 10), 50);

  // Enterprises see their company's payments; workers see their own.
  let scopeColumn: string;
  let scopeId: string;
  if (requesterRole === 'enterprise' && requesterId) {
    const ctx = await resolveCompanyContextOrSelf(requesterId, requesterRole);
    if (!ctx) return res.status(403).json({ error: 'You do not belong to a company' });
    scopeColumn = 'p.enterprise_id';
    scopeId = ctx.ownerUserId;
  } else if (requesterRole === 'worker' && requesterId) {
    scopeColumn = 'p.worker_id';
    scopeId = requesterId;
  } else {
    return res.status(403).json({ error: 'Not authorized' });
  }

  try {
    const result = await query(
      `SELECT p.id, p.enterprise_id, p.worker_id, u.email AS worker_email,
              e.email AS enterprise_email, comp.company_name,
              p.amount, p.currency, p.status, 'stellar' AS rail, p.stellar_tx_hash,
              p.created_at, p.updated_at
         FROM payments p
         LEFT JOIN users u ON u.id = p.worker_id
         LEFT JOIN users e ON e.id = p.enterprise_id
         LEFT JOIN enterprises comp ON comp.user_id = p.enterprise_id
         WHERE ${scopeColumn} = $1
         ORDER BY p.created_at DESC
         LIMIT $2`,
      [scopeId, limit],
    );
    res.json({ payments: result.rows });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payouts/currencies — supported payout currencies (for UI selectors).
 * Registered before /payouts/:id so it isn't captured by the :id param.
 */
router.get('/currencies', (_req, res) => {
  res.json({ currencies: PAYOUT_CURRENCIES });
});

/**
 * GET /payouts/fx — live USD→currency rates for the supported payout currencies.
 * Lets the employer form preview the local amount a worker will receive.
 */
router.get('/fx', async (_req, res, next) => {
  try {
    const rates = await getUsdRates();
    const out: Record<string, number> = { USDC: 1 };
    for (const c of PAYOUT_CURRENCIES) {
      if (c.kind === 'local' && rates[c.code]) out[c.code] = rates[c.code];
    }
    res.json({ base: 'USD', rates: out });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payouts/xlm-price — current XLM→USD price (CoinGecko), cached 5 min.
 * Registered before /payouts/:id so it isn't captured by the :id param.
 * Delegates to lib/fx.ts's getXlmUsd() (used elsewhere for amountToUsd
 * conversions) instead of keeping a second, independent 5-minute cache of
 * the same CoinGecko price.
 */
router.get('/xlm-price', async (_req, res, next) => {
  try {
    res.json({ usd: await getXlmUsd() });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payouts/:id — full detail for a single payment (for the detail modal).
 */
router.get('/:id', async (req, res, next) => {
  const requesterId = req.headers['x-user-id'] as string | undefined;
  const requesterRole = req.headers['x-user-role'] as string | undefined;

  try {
    const result = await query(
      `SELECT p.id, p.enterprise_id, p.worker_id, p.amount, p.currency, p.status,
              p.stellar_tx_hash, p.stellar_destination, p.description AS memo,
              p.failure_reason, p.fee_paid_xlm, p.batch_id, p.idempotency_key,
              p.rail, p.provider_reference,
              p.created_at, p.completed_at, p.failed_at, p.updated_at,
              w.email AS worker_email, e.email AS enterprise_email, comp.company_name
         FROM payments p
         LEFT JOIN users w ON w.id = p.worker_id
         LEFT JOIN users e ON e.id = p.enterprise_id
         LEFT JOIN enterprises comp ON comp.user_id = p.enterprise_id
        WHERE p.id = $1`,
      [req.params.id],
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Payment not found' });

    const payment = result.rows[0];
    // Only the company (owner/admin/member) or worker involved can view this payment.
    let authorized = requesterId === payment.worker_id;
    if (!authorized && requesterRole === 'enterprise' && requesterId) {
      const ctx = await resolveCompanyContextOrSelf(requesterId, requesterRole);
      authorized = !!ctx && ctx.ownerUserId === payment.enterprise_id;
    }
    if (!authorized) {
      return res.status(403).json({ error: 'Not authorized to view this payment' });
    }

    // Enrich with USD value and (for issued currencies) the FX rate used.
    const usd = await amountToUsd(payment.currency, Number(payment.amount)).catch(() => 0);
    let fxRate: number | null = null;
    if (payment.currency !== 'XLM' && payment.currency !== 'USDC') {
      const rates = await getUsdRates().catch(() => ({} as Record<string, number>));
      fxRate = Number(rates[payment.currency]) || null;
    }

    res.json({
      ...payment,
      rail: 'stellar',
      usd_value: Math.round(usd * 100) / 100,
      fx_rate: fxRate, // units of `currency` per 1 USD (USDC = 1, XLM = null)
    });
  } catch (err) {
    next(err);
  }
});

export default router;
