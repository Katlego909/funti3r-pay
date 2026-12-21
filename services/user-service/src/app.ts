import { getRedis, query } from '@funti3r/database';
import { createLogger, errorHandler, registerHealth, requestContext, requireGatewayIdentity, requireRole } from '@funti3r/shared-utils';
import cookieParser from 'cookie-parser';
import express from 'express';
import { readJsonBody } from './lib/readJsonBody.js';
import { metrics } from './metrics.js';
import adminRouter from './routes/admin.js';
import authenticationRouter from './routes/authentication.js';
import companyInvitesRouter from './routes/companyInvites.js';
import notificationsRouter from './routes/notifications.js';
import passkeysRouter from './routes/passkeys.js';
import recoveryRouter from './routes/recovery.js';
import registrationRouter from './routes/registration.js';
import usersRouter from './routes/users.js';
import workerInvitesRouter from './routes/workerInvites.js';

const logger = createLogger('UserService');
const app: express.Express = express();

app.use(cookieParser());
app.use(readJsonBody);
app.use(requireGatewayIdentity());
app.use(requestContext('UserService', metrics.observeRequest));

// The platform admin console's account and company routes: admins only (the gateway checks the same role first).
app.use('/admin', requireRole('admin'), adminRouter);
app.get('/metrics', metrics.handler);

// Sign-in needs both: passkey challenges and refresh sessions live in Redis.
registerHealth(app, 'user-service', {
  database: { critical: true, run: async () => { await query('SELECT 1'); } },
  redis: { critical: true, run: async () => { await (await getRedis()).ping(); } },
});

app.use(registrationRouter);
app.use(authenticationRouter);
app.use(passkeysRouter);
app.use(usersRouter);
app.use(workerInvitesRouter);
app.use(companyInvitesRouter);
app.use(notificationsRouter);
app.use(recoveryRouter);

// Last, after every route: the one place a thrown error becomes a response.
app.use(errorHandler(logger));

export default app;
