import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { mountProxyRoutes, stripApiPrefix } from './routes.js';
import { randomUUID } from 'node:crypto';
import { createLogger, errorHandler, installProcessHandlers, assertInternalAuthConfigured, assertJwtConfigured, stripIdentity, requestContext, createMetrics } from '@funti3r/shared-utils';
import { initPostgres, initRedis, getRedis } from '@funti3r/database';
import { createAuthMiddleware } from './middleware/auth.js';

const logger = createLogger('APIGateway');
installProcessHandlers(logger);
const app = express();
// Behind Caddy and the dashboard's nginx there are two proxy hops; trusting exactly that many makes req.ip the
// real client (and rate limits per client, not one shared bucket). 0 when the gateway is reached directly (dev).
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 0));
const PORT = parseInt(process.env.API_PORT || '3000', 10);

const USER_SERVICE    = process.env.USER_SERVICE_URL    || 'http://localhost:3001';
const PAYMENT_SERVICE = process.env.PAYMENT_SERVICE_URL || 'http://localhost:3002';
const COMPLIANCE_URL  = process.env.COMPLIANCE_SERVICE_URL || 'http://localhost:3003';
const ANALYTICS_URL   = process.env.ANALYTICS_SERVICE_URL  || 'http://localhost:3004';

// Single source of truth for which frontend origins may talk to this gateway —
// used both for CORS and for the returnTo redirect allowlist below, so the
// two controls can't drift out of sync with each other.
if (process.env.NODE_ENV === 'production' && !process.env.ALLOWED_ORIGINS) {
  throw new Error('ALLOWED_ORIGINS must be set in production: the localhost defaults must never serve real traffic');
}
if (process.env.NODE_ENV === 'development' && process.env.PUBLIC_ORIGIN?.startsWith('https://')) {
  // Development switches the global and auth rate limits off; a public https origin means this is not a dev machine.
  throw new Error('NODE_ENV=development with a public https PUBLIC_ORIGIN: refusing to start with rate limits off');
}

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS?.split(',') ?? [
  'http://localhost:3100', // the dashboard
  'http://localhost:3102',
  'http://localhost:3200', // the admin console
]).map((o) => o.trim());

// ── Security & basics ─────────────────────────────────────────────────────────

app.use(helmet());
app.use(cors({
  origin: ALLOWED_ORIGINS,
  credentials: true,
}));

// Every request gets an id that follows it through every service and into every log line. A client may supply one
// (to correlate with its own logs) but only in a plain, bounded form; anything else is replaced, so a caller cannot
// inject arbitrary text into our logs through this header.
const metrics = createMetrics('api-gateway');
const PLAIN_REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;
app.use((req, _res, next) => {
  const supplied = req.headers['x-request-id'];
  req.headers['x-request-id'] = typeof supplied === 'string' && PLAIN_REQUEST_ID.test(supplied) ? supplied : randomUUID();
  next();
});
// Access log + request metrics for every request, including ones the auth or rate limits turn away.
app.use(requestContext('APIGateway', metrics.observeRequest));
// Before the limiters, the auth check and the proxies: each knows a route only by its real path (see routes.ts).
app.use(stripApiPrefix);

// ── Rate limiting ─────────────────────────────────────────────────────────────
// Every limiter counts in Redis, so a limit holds across gateway instances instead of multiplying with them. If Redis
// is down the global limiter serves the request: a cache outage must not become a full outage. The limits that guard
// sign-in and money-moving writes fail closed instead: with Redis gone they refuse, because an attacker who can take
// the cache down must not thereby remove brute-force protection.

const LIMIT_STORE_TIMEOUT_MS = 2000;
async function withTimeout<T>(run: () => Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([run(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('rate limit store timed out')), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

const redisLimits = (prefix: string, failClosed = false): { passOnStoreError: boolean; store: RedisStore } => ({
  passOnStoreError: !failClosed,
  store: new RedisStore({
    prefix,
    // The Redis client queues commands while it reconnects, so with Redis down a check would wait for ever. A limit that
    // cannot be read within a moment counts as a store error: the request is served or refused as the limiter decides.
    sendCommand: (...args: string[]) => withTimeout(async () => (await getRedis()).sendCommand(args), LIMIT_STORE_TIMEOUT_MS),
  }),
});

const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please slow down' },
  ...redisLimits('rl:global:'),
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many auth attempts, please wait' },
  ...redisLimits('rl:auth:', true),
});

if (process.env.NODE_ENV !== 'development') {
  app.use(globalLimiter);
  app.use('/auth', authLimiter);
}

/**
 * Money-moving and identity-submitting writes get a tight per-user limit (per IP before login). It runs in every environment: a stuck client or a stolen session cannot hammer
 * payouts, cash-outs or KYC. Reads are not limited here.
 */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const moneyLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests for this action, please slow down' },
  skip: (req) => !WRITE_METHODS.has(req.method),
  keyGenerator: (req) => {
    const user = req.headers['x-user-id'];
    // ipKeyGenerator collapses an IPv6 address to its /56 so one client cannot dodge the limit by rotating addresses.
    return typeof user === 'string' && user ? `user:${user}` : `ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
  },
  ...redisLimits('rl:money:', true),
});

// A client never gets to say who it is: drop any identity headers it sent (public routes included),
// then the auth middleware sets and signs the real ones from the verified token.
assertInternalAuthConfigured();
assertJwtConfigured();
app.use((req, _res, next) => {
  stripIdentity(req.headers);
  next();
});

// ── Auth middleware ───────────────────────────────────────────────────────────

app.use(createAuthMiddleware());
// After auth, so the limit is per signed-in user.
app.use(['/payouts', '/escrows', '/cashouts', '/schedules', '/compliance', '/wallets', '/admin'], moneyLimiter);


// ── Own endpoints ─────────────────────────────────────────────────────────────

app.get('/', (_, res) => {
  res.json({ name: 'Funti3r-Pay API Gateway', version: '0.1.0', docs: '/health' });
});

app.get('/health', (_, res) => {
  res.json({ status: 'healthy', service: 'api-gateway', uptime: process.uptime() });
});

const ALLOWED_REDIRECT_ORIGINS = new Set(ALLOWED_ORIGINS);

app.get('/auth.html', (req, res) => {
  const requested = req.query.returnTo as string | undefined;
  // Validate returnTo is an explicitly allowed origin to prevent open-redirect / XSS.
  let returnTo = 'http://localhost:3100';
  if (requested) {
    try {
      const origin = new URL(requested).origin;
      if (ALLOWED_REDIRECT_ORIGINS.has(origin)) returnTo = requested;
      else logger.warn('auth.html: rejected disallowed returnTo', { returnTo: requested });
    } catch {
      logger.warn('auth.html: rejected malformed returnTo', { returnTo: requested });
    }
  }
  // JSON-encode so the value is safely embedded in a JS string literal.
  const safeReturnTo = JSON.stringify(returnTo);
  res.send(`<!DOCTYPE html>
<html>
<head>
  <title>Funti3r-Pay Authentication</title>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width">
</head>
<body style="font-family: system-ui; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0;">
  <div style="text-align: center;">
    <h1>Authenticating...</h1>
    <p>Please wait while we set up your authentication.</p>
  </div>
  <script>
    var dest = ${safeReturnTo};
    sessionStorage.setItem('authReturnTo', dest);
    window.location.href = dest;
  </script>
</body>
</html>`);
});

app.get('/status', async (_, res) => {
  const checks = await Promise.allSettled([
    initPostgres(),
    initRedis(),
  ]);

  const [pg, redis] = checks.map((r) =>
    r.status === 'fulfilled' ? 'connected' : 'unavailable',
  );

  const healthy = checks.every((r) => r.status === 'fulfilled');
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'operational' : 'degraded',
    services: { postgres: pg, redis },
    timestamp: new Date().toISOString(),
  });
});

mountProxyRoutes(app, { user: USER_SERVICE, payment: PAYMENT_SERVICE, compliance: COMPLIANCE_URL, analytics: ANALYTICS_URL });

// ── Error Handler ────────────────────────────────────────────────────────────

// Last, after every route: the one place a thrown error becomes a response.
app.use(errorHandler(logger));

// ── Start ─────────────────────────────────────────────────────────────────────

async function start(): Promise<void> {
  try {
    await initPostgres();
    logger.info('PostgreSQL connected');
  } catch { logger.warn('PostgreSQL unavailable at startup'); }

  try {
    await initRedis();
    logger.info('Redis connected');
  } catch { logger.warn('Redis unavailable at startup'); }

  // Metrics are served on their own port, reachable by the monitoring stack inside the network and never published
  // or proxied, so nothing on the public port exposes them.
  const metricsApp = express();
  metricsApp.get('/metrics', metrics.handler);
  metricsApp.listen(parseInt(process.env.METRICS_PORT || '9464', 10), '0.0.0.0');

  app.listen(PORT, '0.0.0.0', () => {
    logger.info(`API Gateway running on port ${PORT}`);
  });
}

start().catch((err) => {
  logger.error('Failed to start', { error: String(err) });
  process.exit(1);
});
