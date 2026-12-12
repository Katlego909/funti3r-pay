import express from 'express';
import axios from 'axios';
import { errorHandler, createLogger, registerHealth, requestContext, requireGatewayIdentity, requireRole, stellarNetwork } from '@funti3r/shared-utils';
import { getRedis, query } from '@funti3r/database';
import { metrics } from './lib/metrics.js';
import adminRouter from './routes/admin.js';
import cashoutsRouter from './routes/cashouts.js';
import escrowsRouter from './routes/escrows.js';
import payoutsRouter from './routes/payouts.js';
import schedulesRouter from './routes/schedules.js';
import walletsRouter from './routes/wallets.js';

const logger = createLogger('PaymentService');

const app: express.Express = express();
app.use(express.json({ limit: '100kb' }));
app.use(requireGatewayIdentity());
app.use(requestContext('PaymentService', metrics.observeRequest));
app.get('/metrics', metrics.handler);

// ── Routers ───────────────────────────────────────────────────────────────────

app.use('/schedules', schedulesRouter);
app.use('/escrows', escrowsRouter);
app.use('/cashouts', cashoutsRouter);
// The platform admin console's money routes: admins only (the gateway checks the same role first).
app.use('/admin', requireRole('admin'), adminRouter);
app.use('/wallets', walletsRouter);
app.use('/payouts', payoutsRouter);

// ── Health ────────────────────────────────────────────────────────────────────

// The database is essential; Redis only caches balances, and Stellar's Horizon is a third party whose outage should
// show up here without making this service refuse the requests that do not need it.
registerHealth(app, 'payment-service', {
  database: { critical: true, run: async () => { await query('SELECT 1'); } },
  redis: { critical: false, run: async () => { await (await getRedis()).ping(); } },
  horizon: {
    critical: false,
    run: async () => { await axios.get(stellarNetwork().horizonUrl, { timeout: 2500 }); },
  },
});

// Last, after every route: the one place a thrown error becomes a response.
app.use(errorHandler(logger));

export default app;
