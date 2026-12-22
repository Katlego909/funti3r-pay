/**
 * The sign-in routes against a real Postgres and Redis, with real WebAuthn verification: a software authenticator
 * below plays the browser and device. Needs DATABASE_URL naming a database with "test" in it (users cannot be deleted,
 * so never a real one) and REDIS_URL. Skipped without DATABASE_URL, except in CI, where that is a failure.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const ORIGIN = 'http://localhost:3100';
const databaseUrl = process.env.DATABASE_URL;
const skip = !databaseUrl && !process.env.CI ? 'DATABASE_URL not set' : false;

Object.assign(process.env, {
  NODE_ENV: 'test',
  JWT_SECRET: randomBytes(32).toString('hex'),
  INTERNAL_AUTH_SECRET: randomBytes(32).toString('hex'),
  MASTER_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  STELLAR_NETWORK: 'testnet',
  RP_ID: 'localhost',
  RP_ORIGINS: ORIGIN,
  RESEND_API_KEY: 'test-key',
  APP_URL: ORIGIN,
  ENABLE_DEV_LOGIN: 'true',
});

// ── A software passkey device ────────────────────────────────────────────────

const sha256 = (data: string | Buffer): Buffer => createHash('sha256').update(data).digest();

/** Just enough CBOR for a registration: small maps, byte strings, text and integers. */
function cbor(value: number | string | Buffer | Map<number | string, unknown>): Buffer {
  const head = (major: number, n: number): Buffer =>
    n < 24 ? Buffer.from([(major << 5) | n])
      : n < 256 ? Buffer.from([(major << 5) | 24, n])
        : Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v as never)])]);
}

interface Passkey { id: Buffer; privateKey: KeyObject; publicKey: KeyObject; counter: number }

function newPasskey(): Passkey {
  return { id: randomBytes(32), counter: 0, ...generateKeyPairSync('ec', { namedCurve: 'P-256' }) };
}

const clientData = (type: string, challenge: string, origin: string): Buffer =>
  Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

const authData = (flags: number, counter: number, attested?: Buffer): Buffer => {
  const count = Buffer.alloc(4);
  count.writeUInt32BE(counter);
  return Buffer.concat([sha256('localhost'), Buffer.from([flags]), count, attested ?? Buffer.alloc(0)]);
};

/** What the browser returns from creating a passkey. */
function attest(key: Passkey, challenge: string, origin = ORIGIN): Record<string, unknown> {
  const jwk = key.publicKey.export({ format: 'jwk' });
  const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]));
  const attested = Buffer.concat([Buffer.alloc(16), Buffer.from([0, key.id.length]), key.id, cose]);
  const attestationObject = cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData(0x45, 0, attested)]]));
  return {
    id: key.id.toString('base64url'), rawId: key.id.toString('base64url'), type: 'public-key', clientExtensionResults: {},
    response: {
      clientDataJSON: clientData('webauthn.create', challenge, origin).toString('base64url'),
      attestationObject: attestationObject.toString('base64url'),
      transports: ['internal'],
    },
  };
}

/** What the browser returns from signing in with a passkey. `signWith` lets a test sign with the wrong key. */
function assertion(key: Passkey, challenge: string, signWith: KeyObject = key.privateKey): Record<string, unknown> {
  const data = authData(0x05, ++key.counter);
  const client = clientData('webauthn.get', challenge, ORIGIN);
  return {
    id: key.id.toString('base64url'), rawId: key.id.toString('base64url'), type: 'public-key', clientExtensionResults: {},
    response: {
      clientDataJSON: client.toString('base64url'),
      authenticatorData: data.toString('base64url'),
      signature: sign('sha256', Buffer.concat([data, sha256(client)]), signWith).toString('base64url'),
    },
  };
}

// ── The service under test ───────────────────────────────────────────────────

let server: Server;
let base: string;
let db: typeof import('@funti3r/database');
const emailed: string[] = [];
const realFetch = globalThis.fetch;

interface Reply { status: number; body: any; cookie?: string }

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const res = await realFetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  return { status: res.status, body: await res.json().catch(() => null), cookie };
}

const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });
/** The identity headers the gateway adds after checking the token (unsigned is accepted only under NODE_ENV=test). */
const asUser = (id: string, role = 'worker'): Record<string, string> => ({ 'x-user-id': id, 'x-user-role': role });
const newEmail = (): string => `auth-${randomBytes(8).toString('hex')}@example.test`;

async function register(email = newEmail(), key = newPasskey()): Promise<{ email: string; key: Passkey; userId: string; token: string; cookie: string }> {
  const start = await call('POST', '/auth/register/start', { email, role: 'worker', origin: ORIGIN });
  const done = await call('POST', '/auth/register/finish', { email, origin: ORIGIN, credential: attest(key, start.body.challenge) });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  return { email, key, userId: done.body.userId, token: done.body.accessToken, cookie: done.cookie! };
}

async function addPasskey(email: string, token: string, label?: string): Promise<Passkey> {
  const key = newPasskey();
  const start = await call('POST', '/auth/register/start', { email, origin: ORIGIN }, bearer(token));
  const done = await call('POST', '/auth/register/finish', { email, origin: ORIGIN, label, credential: attest(key, start.body.challenge) }, bearer(token));
  assert.equal(done.status, 201, JSON.stringify(done.body));
  return key;
}

async function login(email: string, key: Passkey, signWith?: KeyObject): Promise<Reply> {
  const start = await call('POST', '/auth/login/start', { email, origin: ORIGIN });
  return call('POST', '/auth/login/finish', { email, origin: ORIGIN, credential: assertion(key, start.body.challenge, signWith) });
}

const passkeysOf = async (userId: string): Promise<Array<{ id: string; label: string | null }>> =>
  (await call('GET', '/users/me/passkeys', undefined, asUser(userId))).body.passkeys;

describe('sign-in routes', { skip }, () => {
  before(async () => {
    assert.ok(databaseUrl && process.env.REDIS_URL, 'DATABASE_URL and REDIS_URL must be set');
    assert.match(new URL(databaseUrl).pathname, /test/, 'These tests write users that cannot be deleted: use a test database');
    // Email goes to the test, everything else goes where it was going.
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).startsWith('https://api.resend.com/')) {
        emailed.push(String(init?.body));
        return new Response('{}', { status: 200 });
      }
      return realFetch(input, init);
    }) as typeof fetch;

    db = await import('@funti3r/database');
    await db.initPostgres();
    await db.runInitialMigrations(join(dirname(fileURLToPath(import.meta.url)), '../../../database/migrations'));
    await db.initRedis();
    const { default: app } = await import('../app.js');
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    server?.close();
    await db?.closeRedis();
    await db?.closePostgres();
  });

  test('registering creates the account with an encrypted wallet key and a session', async () => {
    const account = await register();
    assert.match(account.cookie, /^refresh_token=.+/);
    const row = (await db.query('SELECT role, stellar_public_key, stellar_secret_key FROM users WHERE id = $1', [account.userId])).rows[0];
    assert.equal(row.role, 'worker');
    assert.match(row.stellar_public_key, /^G[A-Z2-7]{55}$/);
    assert.doesNotMatch(row.stellar_secret_key, /^S[A-Z2-7]{55}$/);
  });

  test('nobody registers as an admin, or from another site', async () => {
    const email = newEmail();
    assert.equal((await call('POST', '/auth/register/start', { email, role: 'admin', origin: ORIGIN })).status, 400);
    const start = await call('POST', '/auth/register/start', { email, role: 'worker', origin: ORIGIN });
    const evil = 'https://evil.example';
    const done = await call('POST', '/auth/register/finish', { email, origin: evil, credential: attest(newPasskey(), start.body.challenge, evil) });
    assert.equal(done.status, 400);
    assert.equal((await db.query('SELECT 1 FROM users WHERE email = $1', [email])).rows.length, 0);
  });

  test('knowing an email is not enough to add a passkey to it, or to list its passkeys', async () => {
    const victim = await register();
    const stranger = await register();
    for (const headers of [{}, bearer(stranger.token)]) {
      const start = await call('POST', '/auth/register/start', { email: victim.email, origin: ORIGIN }, headers);
      assert.deepEqual(start.body.excludeCredentials, []);
      const done = await call('POST', '/auth/register/finish', { email: victim.email, origin: ORIGIN, credential: attest(newPasskey(), start.body.challenge) }, headers);
      assert.equal(done.status, 409);
    }
    assert.equal((await passkeysOf(victim.userId)).length, 1);
  });

  test('the passkey signs in; a wrong signature does not', async () => {
    const account = await register();
    const ok = await login(account.email, account.key);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.userId, account.userId);
    assert.equal((await login(account.email, account.key, newPasskey().privateKey)).status, 401);
  });

  test('a signed answer works once', async () => {
    const account = await register();
    const start = await call('POST', '/auth/login/start', { email: account.email, origin: ORIGIN });
    const body = { email: account.email, origin: ORIGIN, credential: assertion(account.key, start.body.challenge) };
    assert.equal((await call('POST', '/auth/login/finish', body)).status, 200);
    assert.equal((await call('POST', '/auth/login/finish', body)).status, 400);
  });

  test('an unknown email looks like a known one and fails like a wrong passkey', async () => {
    const email = newEmail();
    const known = await register();
    const [a, b] = [
      await call('POST', '/auth/login/start', { email, origin: ORIGIN }),
      await call('POST', '/auth/login/start', { email: known.email, origin: ORIGIN }),
    ];
    assert.equal(a.status, 200);
    assert.deepEqual(Object.keys(a.body).sort(), Object.keys(b.body).sort());
    assert.equal((await login(email, newPasskey())).status, 401);
  });

  test('a second passkey is added beside the first, both sign in, and a device is not offered twice', async () => {
    const account = await register();
    const second = await addPasskey(account.email, account.token, '  Work   laptop ');

    assert.equal((await login(account.email, account.key)).status, 200);
    assert.equal((await login(account.email, second)).status, 200);
    assert.deepEqual((await passkeysOf(account.userId)).map((p) => p.label), [null, 'Work laptop']);
    const offered = await call('POST', '/auth/login/start', { email: account.email, origin: ORIGIN });
    assert.equal(offered.body.allowCredentials.length, 2);
    const adding = await call('POST', '/auth/register/start', { email: account.email, origin: ORIGIN }, bearer(account.token));
    assert.equal(adding.body.excludeCredentials.length, 2);
  });

  test('one account cannot sign in as another with its own passkey', async () => {
    const victim = await register();
    const attacker = await register();
    assert.equal((await login(victim.email, attacker.key)).status, 401);
  });

  test('a removed passkey no longer signs in, the last one stays, and only the owner can remove one', async () => {
    const account = await register();
    const other = await register();
    const second = await addPasskey(account.email, account.token);
    const [first, added] = await passkeysOf(account.userId);
    const remove = (id: string, userId = account.userId): Promise<Reply> => call('DELETE', `/users/me/passkeys/${id}`, undefined, asUser(userId));

    assert.equal((await remove(added!.id, other.userId)).status, 404);
    assert.equal((await remove(added!.id)).status, 200);
    assert.equal((await login(account.email, second)).status, 401);
    assert.equal((await remove(first!.id)).status, 409);
    assert.equal((await login(account.email, account.key)).status, 200);
    assert.equal((await remove('not-a-uuid')).status, 404);
    const notices = await db.query("SELECT type FROM notifications WHERE user_id = $1 AND type LIKE 'passkey_%' ORDER BY created_at", [account.userId]);
    assert.deepEqual(notices.rows.map((r) => r.type), ['passkey_added', 'passkey_removed']);
  });

  test('two removals at once cannot leave an account with no passkey', async () => {
    // Repeated, because a race does not show on every attempt.
    for (let attempt = 0; attempt < 15; attempt++) {
      const account = await register();
      await addPasskey(account.email, account.token);
      const ids = (await passkeysOf(account.userId)).map((p) => p.id);
      const replies = await Promise.all(ids.map((id) => call('DELETE', `/users/me/passkeys/${id}`, undefined, asUser(account.userId))));
      assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409], `attempt ${attempt}`);
      assert.equal((await passkeysOf(account.userId)).length, 1);
    }
  });

  test('a refresh token works once, and not after signing out', async () => {
    const account = await register();
    const next = await call('POST', '/auth/refresh', {}, { Cookie: account.cookie });
    assert.equal(next.status, 200);
    assert.equal((await call('POST', '/auth/refresh', {}, { Cookie: account.cookie })).status, 401);
    assert.equal((await call('POST', '/auth/logout', {}, { Cookie: next.cookie! })).status, 200);
    assert.equal((await call('POST', '/auth/refresh', {}, { Cookie: next.cookie! })).status, 401);
  });

  test('a suspended account gets no session by passkey or refresh', async () => {
    const account = await register();
    await db.query("UPDATE users SET status = 'suspended' WHERE id = $1", [account.userId]);
    assert.equal((await login(account.email, account.key)).status, 401);
    assert.equal((await call('POST', '/auth/refresh', {}, { Cookie: account.cookie })).status, 401);
  });

  test('a recovery link signs in once, pauses money for 48 hours, and lets a new passkey be added', async () => {
    const account = await register();
    const before = emailed.length;
    assert.equal((await call('POST', '/auth/recovery/start', { email: newEmail() })).status, 200);
    assert.equal(emailed.length, before, 'no email for an address without an account');

    assert.equal((await call('POST', '/auth/recovery/start', { email: account.email })).status, 200);
    const token = /recovery\/verify\?token=([0-9a-f]{64})/.exec(emailed.at(-1)!)![1]!;
    const session = await call('POST', '/auth/recovery/verify', { token });
    assert.equal(session.status, 200);
    assert.equal(session.body.userId, account.userId);
    const holdHours = (Date.parse(session.body.moneyHeldUntil) - Date.now()) / 3_600_000;
    assert.ok(holdHours > 47 && holdHours <= 48, `held for ${holdHours}h`);
    assert.equal((await call('POST', '/auth/recovery/verify', { token })).status, 410);

    const replacement = await addPasskey(account.email, session.body.accessToken, 'New phone');
    assert.equal((await login(account.email, replacement)).status, 200);
  });

  test('only the worker an invite was sent to can accept it, by signing up or signed in', async () => {
    const employer = await register();
    await db.query("UPDATE users SET role = 'enterprise' WHERE id = $1", [employer.userId]);
    const company = await db.query("INSERT INTO enterprises (user_id, company_name) VALUES ($1, 'Invite Test Co') RETURNING id", [employer.userId]);
    await db.query("INSERT INTO enterprise_members (enterprise_id, user_id, company_role) VALUES ($1, $2, 'owner')", [company.rows[0].id, employer.userId]);
    const invitee = await register();
    const someoneElse = await register();
    const invite = await call('POST', '/invites', { email: invitee.email.toUpperCase() }, asUser(employer.userId, 'enterprise'));
    const token: string = invite.body.token;
    assert.equal(invite.status, 201, JSON.stringify(invite.body));
    const accept = (userId: string) => call('POST', `/invites/${token}/accept`, {}, asUser(userId));

    assert.equal((await accept(someoneElse.userId)).status, 410, 'another worker');
    assert.equal((await accept(employer.userId)).status, 410, 'the employer');
    assert.equal((await call('GET', `/invites/${token}`)).status, 200, 'still open for its owner');
    assert.equal((await accept(invitee.userId)).status, 200);
    assert.equal((await accept(invitee.userId)).status, 410, 'used once');
    const team = await db.query<{ worker_id: string }>('SELECT worker_id FROM enterprise_workers ew JOIN enterprises e ON e.id = ew.enterprise_id WHERE e.user_id = $1', [employer.userId]);
    assert.deepEqual(team.rows.map((r) => r.worker_id), [invitee.userId]);
  });

  test('dev sign-in does not exist in production', async () => {
    const account = await register();
    assert.equal((await call('POST', '/auth/dev-login', { email: account.email })).status, 200);
    process.env.NODE_ENV = 'production';
    try {
      assert.equal((await call('POST', '/auth/dev-login', { email: account.email })).status, 404);
    } finally {
      process.env.NODE_ENV = 'test';
    }
  });
});
