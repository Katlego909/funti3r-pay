/**
 * The platform admin console's money routes (mounted at /admin behind requireRole('admin'); the gateway checks the
 * same role first). Read-only views live in lib/adminViews.ts. The one action here, reconciling escrows against the
 * chain, only ever brings the database in line with the contract and is audited. Admins never move anyone's money.
 */
import { Router, type Request, type Response } from 'express';
import type { Router as RouterType } from 'express';
import { query } from '@funti3r/database';
import { isUuid, NotFoundError } from '@funti3r/shared-utils';
import {
  accountMoney, escrowDetail, listAudit, listBatches, listCashouts, listEscrows, listPayments, listSchedules, opsOverview,
  scheduleDetail, type AdminViewDeps,
} from '../lib/adminViews.js';
import { httpStatusOf } from '../lib/horizonErrors.js';
import { getAccountBalance, spendableXlm, sponsorPublicKey } from '../lib/stellar.js';
import { contractState } from '../lib/escrow.js';
import { reconcileEscrows } from '../lib/escrowReconcile.js';
import { audit } from '../lib/audit.js';

const router: RouterType = Router();

const deps: AdminViewDeps = {
  query,
  balances: async (publicKey) => {
    try {
      return await getAccountBalance(publicKey);
    } catch (err) {
      if (httpStatusOf(err) === 404) return []; // not on chain yet: nothing held
      throw err;
    }
  },
  sponsor: async () => {
    const publicKey = sponsorPublicKey();
    return publicKey ? { publicKey, spendableXlm: await spendableXlm(publicKey) } : null;
  },
  contract: contractState,
};

router.get('/money/:userId', async (req, res) => {
  if (!isUuid(req.params.userId)) throw new NotFoundError('Account');
  const money = await accountMoney(req.params.userId, deps);
  if (!money) throw new NotFoundError('Account');
  res.json(money);
});

router.get('/payments', async (req, res) => { res.json(await listPayments(req.query as never, deps)); });
router.get('/escrows', async (req, res) => { res.json(await listEscrows(req.query as never, deps)); });
router.get('/cashouts', async (req, res) => { res.json(await listCashouts(req.query as never, deps)); });
router.get('/batches', async (req, res) => { res.json(await listBatches(req.query as never, deps)); });

/** One record by its id, for the console's detail panels; a malformed or unknown id is a 404. */
const detail = (what: string, read: (id: string, d: AdminViewDeps) => Promise<unknown>) =>
  async (req: Request<{ id: string }>, res: Response) => {
    const found = isUuid(req.params.id) ? await read(req.params.id, deps) : null;
    if (!found) throw new NotFoundError(what);
    res.json(found);
  };
router.get('/escrows/:id', detail('Escrow', escrowDetail));
router.get('/schedules/:id', detail('Schedule', scheduleDetail));
router.get('/schedules', async (req, res) => { res.json(await listSchedules(req.query as never, deps)); });
router.get('/ops', async (_req, res) => { res.json(await opsOverview(deps)); });
router.get('/audit', async (req, res) => { res.json(await listAudit(req.query as never, deps)); });

/**
 * Compares every active escrow with the contract. `repair: false` is a dry run that only reports the drift; otherwise
 * the database is brought in line with the chain (never the other way round). Repairs are audited.
 */
router.post('/ops/reconcile-escrows', async (req, res) => {
  const repair = (req.body as { repair?: unknown } | undefined)?.repair === true;
  const report = await reconcileEscrows({ repair });
  if (repair) {
    await audit({
      actorId: req.headers['x-user-id'] as string, actorRole: 'admin', action: 'escrow.reconciled', entityType: 'escrow',
      entityId: 'all', detail: { checked: report.checked, repaired: report.repaired, unreadable: report.unreadable },
    });
  }
  res.json({ repair, ...report });
});

export default router;
