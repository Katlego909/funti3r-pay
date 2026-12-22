import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

process.env.NODE_ENV = 'test'; // routes are called directly with bare identity headers, no gateway in front
process.env.MASTER_ENCRYPTION_KEY ??= 'ab'.repeat(32);

const { createApp } = await import('./app.js');
const { isSealed } = await import('./pii.js');
const { sealExistingRecords } = await import('./sealExisting.js');
const { screenNames } = await import('./sanctions/screen.js');

const sanctions = { screen: (names: string[]) => screenNames(names), status: async () => null, refresh: async () => ({ entries: 0, rescreened: 0, newlyFlagged: 0 }) };

// A tiny in-memory stand-in for the tables the service touches.
const ADMIN = '00000000-0000-0000-0000-0000000000a1';
const OWNER_A = '00000000-0000-0000-0000-0000000000b1';
const MEMBER_A = '00000000-0000-0000-0000-0000000000b2';
const OWNER_B = '00000000-0000-0000-0000-0000000000c1';
const WORKER_A = '00000000-0000-0000-0000-0000000000d1'; // works for company A
const WORKER_B = '00000000-0000-0000-0000-0000000000d2'; // works for company B

const members = [
  { company: 'A', user: OWNER_A, role: 'owner' },
  { company: 'A', user: MEMBER_A, role: 'member' },
  { company: 'B', user: OWNER_B, role: 'owner' },
];
const workers = [{ company: 'A', worker: WORKER_A }, { company: 'B', worker: WORKER_B }];

let records: Record<string, any>;
let events: any[];
let failAuditWrites = false;
let audits: any[] = [];
let failAudit = false;
let queueSql = '';
let decisionSql = '';

const query = async (sql: string, params: unknown[] = []): Promise<{ rows: any[] }> => {
  if (/ew\.worker_id = ANY/.test(sql)) {
    const [requester, ids] = params as [string, string[]];
    const mine = members.filter((m) => m.user === requester).map((m) => m.company);
    return { rows: workers.filter((w) => mine.includes(w.company) && ids.includes(w.worker)).map((w) => ({ id: w.worker })) };
  }
  if (/FROM kyc_records WHERE user_id = ANY/.test(sql)) {
    const ids = params[0] as string[];
    return { rows: ids.filter((id) => records[id]).map((id) => ({ ...records[id] })) };
  }
  if (/FROM enterprise_members em/.test(sql)) {
    const [requester, target] = params as string[];
    const m = members.find((x) => x.user === requester && workers.some((w) => w.company === x.company && w.worker === target));
    return { rows: m ? [{ company_role: m.role }] : [] };
  }
  if (/INSERT INTO kyc_records/.test(sql)) {
    const [userId, status, data, verifiedAt, sanctionsStatus, matches, expiresAt] = params as string[];
    records[userId] = { id: `rec-${userId}`, user_id: userId, status, data: JSON.parse(data), verified_at: verifiedAt, expires_at: expiresAt, sanctions_status: sanctionsStatus, sanctions_matches: matches, created_at: 'now' };
    return { rows: [records[userId]] };
  }
  if (/INSERT INTO kyc_events/.test(sql)) {
    if (failAuditWrites) throw new Error('audit write failed');
    const [userId, actorId, actorRole, action, detail] = params as string[];
    events.push({ userId, actorId, actorRole, action, detail });
    return { rows: [] };
  }
  if (/SELECT sanctions_status FROM kyc_records/.test(sql)) {
    const r = records[params[0] as string];
    return { rows: r ? [{ sanctions_status: r.sanctions_status }] : [] };
  }
  if (/UPDATE kyc_records\s+SET status/.test(sql)) {
    decisionSql = sql;
    const [status, userId] = params as string[];
    const r = records[userId];
    if (!r) return { rows: [] };
    r.status = status;
    if (status === 'approved') r.sanctions_status = 'clear';
    return { rows: [{ status }] };
  }
  if (/FROM kyc_records WHERE user_id = \$1/.test(sql)) {
    const r = records[params[0] as string];
    const reviewed = events.some((e) => e.userId === params[0] && e.action === 'approved');
    return { rows: r ? [{ ...r, reviewed }] : [] };
  }
  if (/FROM kyc_events/.test(sql)) return { rows: events.filter((e) => e.userId === params[0]) };
  if (/SELECT id, data FROM kyc_records/.test(sql)) return { rows: Object.values(records).filter((r) => r.data) };
  if (/INSERT INTO audit_events/.test(sql)) {
    if (failAudit) throw new Error('audit_events write failed');
    const [actorId, actorRole, action, entityType, entityId, detail] = params as string[];
    audits.push({ actorId, actorRole, action, entityType, entityId, detail: JSON.parse(detail) });
    return { rows: [] };
  }
  if (/UPDATE kyc_records SET data/.test(sql)) {
    const [id, data] = params as string[];
    const r = Object.values(records).find((x) => x.id === id)!;
    r.data = JSON.parse(data);
    return { rows: [] };
  }
  if (/FROM \(SELECT user_id/.test(sql)) {
    queueSql = sql;
    const rows = Object.values(records).filter((r) => r.status === params[0]).map((r) => ({
      user_id: r.user_id, email: `${r.user_id}@example.com`, role: 'worker', status: r.status,
      sanctions_status: r.sanctions_status, submitted_at: r.created_at, updated_at: r.created_at,
    }));
    rows.sort((x, y) => (x.submitted_at < y.submitted_at ? -1 : 1));
    if (/submitted_at DESC/.test(sql)) rows.reverse();
    return { rows };
  }
  if (/SELECT COUNT\(\*\)::int AS count FROM kyc_records/.test(sql)) {
    return { rows: [{ count: Object.values(records).filter((r) => r.status === params[0]).length }] };
  }
  throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
};

let server: Server;
let base: string;
before(async () => {
  server = createApp({ query, autoApprove: false, sanctions }).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.close(); });

const call = (method: string, path: string, as: { id: string; role: string } | null, body?: unknown) =>
  fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(as ? { 'x-user-id': as.id, 'x-user-role': as.role } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

const worker = (id: string) => ({ id, role: 'worker' });
const enterprise = (id: string) => ({ id, role: 'enterprise' });
const admin = { id: ADMIN, role: 'admin' };

const submit = (id: string, fullName = 'Thandi Nkosi') =>
  call('POST', '/submit', worker(id), { userId: id, identity: { fullName, idNumber: '8001015009087' }, bankAccount: { accountNumber: '1234567890' } });

const fresh = () => { records = {}; events = []; audits = []; failAudit = false; };

test('a submission is stored encrypted, never as readable ID or bank numbers', async () => {
  fresh();
  assert.equal((await submit(WORKER_A)).status, 201);
  assert.ok(isSealed(records[WORKER_A].data));
  assert.ok(!JSON.stringify(records[WORKER_A].data).includes('8001015009087'));
  assert.ok(!JSON.stringify(records[WORKER_A].data).includes('1234567890'));
});

test('the user and their own company read the decrypted record', async () => {
  fresh();
  await submit(WORKER_A);
  for (const who of [worker(WORKER_A), enterprise(OWNER_A), enterprise(MEMBER_A)]) {
    const res = await call('GET', `/${WORKER_A}`, who);
    assert.equal(res.status, 200);
    const body = await res.json() as any;
    assert.equal(body.identity.idNumber, '8001015009087');
    assert.equal(body.status, 'pending');
  }
});

test('another company, another worker and anonymous callers cannot read it', async () => {
  fresh();
  await submit(WORKER_A);
  for (const who of [enterprise(OWNER_B), worker(WORKER_B), null]) {
    assert.equal((await call('GET', `/${WORKER_A}`, who)).status, 403);
    assert.equal((await call('GET', `/${WORKER_A}/events`, who)).status, 403);
  }
});

test('you can only submit your own KYC', async () => {
  fresh();
  const res = await call('POST', '/submit', worker(WORKER_B), { userId: WORKER_A, identity: { fullName: 'Thandi Nkosi' } });
  assert.equal(res.status, 403);
  assert.equal(records[WORKER_A], undefined);
});

test('only an owner/admin of the worker\'s own company (or a platform admin) can decide', async () => {
  fresh();
  await submit(WORKER_A);
  assert.equal((await call('POST', `/${WORKER_A}/approve`, enterprise(OWNER_B))).status, 403, 'other company');
  assert.equal((await call('POST', `/${WORKER_A}/approve`, enterprise(MEMBER_A))).status, 403, 'plain member');
  assert.equal((await call('POST', `/${WORKER_A}/approve`, worker(WORKER_A))).status, 403, 'the worker themself');
  assert.equal(records[WORKER_A].status, 'pending');

  assert.equal((await call('POST', `/${WORKER_A}/approve`, enterprise(OWNER_A))).status, 200);
  assert.equal(records[WORKER_A].status, 'approved');
  assert.equal((await call('POST', `/${WORKER_A}/reject`, admin, { reason: 'bad scan' })).status, 200);
  assert.equal(records[WORKER_A].status, 'rejected');
});

test('an employer cannot clear a sanctions flag; a platform admin can, and it is recorded', async () => {
  fresh();
  const res = await submit(WORKER_A, 'Sanctions Test Subject');
  assert.equal(((await res.json()) as any).sanctions_status, 'flagged');
  assert.equal(records[WORKER_A].status, 'rejected');

  const denied = await call('POST', `/${WORKER_A}/approve`, enterprise(OWNER_A));
  assert.equal(denied.status, 403);
  assert.equal(records[WORKER_A].sanctions_status, 'flagged');

  assert.equal((await call('POST', `/${WORKER_A}/approve`, admin)).status, 200);
  assert.equal(records[WORKER_A].sanctions_status, 'clear');
  assert.deepEqual(events.map((e) => e.action), ['submitted', 'approved', 'flag_cleared']);
});

test('every decision is written to the audit trail with who made it', async () => {
  fresh();
  await submit(WORKER_A);
  await call('POST', `/${WORKER_A}/approve`, enterprise(OWNER_A));
  await call('POST', `/${WORKER_A}/reject`, enterprise(OWNER_A), { reason: 'ID expired' });

  assert.deepEqual(events.map((e) => [e.action, e.actorId, e.actorRole]), [
    ['submitted', WORKER_A, 'worker'],
    ['approved', OWNER_A, 'enterprise'],
    ['rejected', OWNER_A, 'enterprise'],
  ]);
  assert.equal(JSON.parse(events[2].detail).reason, 'ID expired');

  const res = await call('GET', `/${WORKER_A}/events`, enterprise(OWNER_A));
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as any).events.length, 3);
});

test('records written before encryption are sealed on boot and still read back', async () => {
  fresh();
  records[WORKER_A] = { id: 'legacy', user_id: WORKER_A, status: 'approved', sanctions_status: 'clear', created_at: 'then', data: { identity: { fullName: 'Old Record', idNumber: '7001015009087' } } };
  assert.equal(await sealExistingRecords(query), 1);
  assert.ok(isSealed(records[WORKER_A].data));
  assert.equal(await sealExistingRecords(query), 0, 'second run changes nothing');

  const body = await (await call('GET', `/${WORKER_A}`, worker(WORKER_A))).json() as any;
  assert.equal(body.identity.idNumber, '7001015009087');
});

test('an approval carries an expiry (a year by default); a pending submission has none', async () => {
  fresh();
  await submit(WORKER_A);
  assert.equal(records[WORKER_A].expires_at, null);

  const approvedServer = createApp({ query, autoApprove: true, sanctions, validityDays: 30 }).listen(0);
  try {
    const url = `http://127.0.0.1:${(approvedServer.address() as AddressInfo).port}`;
    await fetch(`${url}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': WORKER_B, 'x-user-role': 'worker' },
      body: JSON.stringify({ userId: WORKER_B, identity: { fullName: 'Lerato Dlamini' } }),
    });
    const days = (Date.parse(records[WORKER_B].expires_at) - Date.now()) / 86_400_000;
    assert.ok(days > 29 && days <= 30, `expires in ${days} days`);
  } finally {
    approvedServer.close();
  }
});

test('anyone can screen bare names; the platform admin refreshes the list', async () => {
  fresh();
  const hit = await (await call('POST', '/screen', worker(WORKER_A), { names: ['Sanctions Test Subject', 'Thandi Nkosi'] })).json() as any;
  assert.equal(hit.matches.length, 1);
  assert.equal((await call('POST', '/screen', worker(WORKER_A), { names: 'nope' })).status, 400);
  assert.equal((await call('POST', '/screen', worker(WORKER_A), { names: Array(21).fill('A Name') })).status, 400, 'too many names');
  assert.equal((await call('POST', '/screen', worker(WORKER_A), { names: ['x'.repeat(201)] })).status, 400, 'a name that long is not a name');

  assert.equal((await call('POST', '/sanctions/refresh', enterprise(OWNER_A))).status, 403);
  assert.equal((await call('POST', '/sanctions/refresh', admin)).status, 200);
});

test('KYC status is only visible to the person, an admin, their employer, or another service', async () => {
  fresh();
  await submit(WORKER_A);
  const status = (as: { id: string; role: string } | null, id = WORKER_A) => call('GET', `/${id}/status`, as);
  assert.equal((await status(worker(WORKER_A))).status, 200, 'the worker themself');
  assert.equal((await status(admin)).status, 200, 'a platform admin');
  assert.equal((await status(enterprise(OWNER_A))).status, 200, 'the company that employs them');
  assert.equal((await status(enterprise(MEMBER_A))).status, 200, 'a member of that company');
  assert.equal((await status(null)).status, 200, 'another service on the internal network (no identity)');
  assert.equal((await status(worker(WORKER_B))).status, 403, 'an unrelated worker');
  assert.equal((await status(enterprise(OWNER_B))).status, 403, 'another company');
  assert.equal((await status(admin, 'not-an-id')).status, 400, 'a malformed id');
});

test('bulk KYC status returns only the people the caller may see', async () => {
  fresh();
  await submit(WORKER_A);
  await submit(WORKER_B, 'Amara Okafor');
  const bulk = async (as: { id: string; role: string } | null, userIds: unknown) =>
    (await (await call('POST', '/status/bulk', as, { userIds })).json()) as any;
  const both = [WORKER_A, WORKER_B];
  assert.deepEqual(Object.keys((await bulk(enterprise(OWNER_A), both)).statuses), [WORKER_A], 'company A sees only its worker');
  assert.deepEqual(Object.keys((await bulk(worker(WORKER_B), both)).statuses), [WORKER_B], 'a worker sees only themself');
  assert.deepEqual(Object.keys((await bulk(admin, both)).statuses).sort(), both.sort(), 'an admin sees everyone');
  assert.deepEqual(Object.keys((await bulk(null, both)).statuses).sort(), both.sort(), 'an internal call sees everyone');
  assert.deepEqual((await bulk(worker(WORKER_A), [WORKER_B, 'not-an-id'])).statuses, {}, 'nothing for ids you may not see');
  assert.equal((await call('POST', '/status/bulk', admin, { userIds: Array(501).fill(WORKER_A) })).status, 400, 'too many ids');
  assert.equal((await call('POST', '/status/bulk', admin, { userIds: [42] })).status, 400, 'ids must be strings');
});

test('the status says what verified rests on: a reviewer, an auto-approval or no submission at all', async () => {
  fresh();
  await submit(WORKER_A);
  assert.equal(((await (await call('GET', `/${WORKER_A}/status`, null)).json()) as any).basis, 'none', 'pending');

  await call('POST', `/${WORKER_A}/approve`, enterprise(OWNER_A));
  assert.equal(((await (await call('GET', `/${WORKER_A}/status`, null)).json()) as any).basis, 'reviewed');

  records[WORKER_B] = { id: 'r2', user_id: WORKER_B, status: 'approved', sanctions_status: 'clear', created_at: 'x', data: null };
  assert.equal(((await (await call('GET', `/${WORKER_B}/status`, null)).json()) as any).basis, 'auto-approved');

  const auto = createApp({ query, autoApprove: true, sanctions }).listen(0);
  try {
    const url = `http://127.0.0.1:${(auto.address() as AddressInfo).port}`;
    const none = await (await fetch(`${url}/${OWNER_B}/status`)).json() as any;
    assert.deepEqual([none.status, none.basis], ['verified', 'no-submission']);
    const many = await (await fetch(`${url}/status/bulk`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userIds: [OWNER_B] }) })).json() as any;
    assert.deepEqual([many.statuses[OWNER_B].status, many.statuses[OWNER_B].basis], ['verified', 'no-submission']);
  } finally {
    auto.close();
  }
});

test('the sanctions list status is reachable (not mistaken for a user id)', async () => {
  fresh();
  const res = await call('GET', '/sanctions/status', enterprise(OWNER_A));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { list: null });
});

test('behind the gateway: forged identity headers are rejected, gateway-signed ones are accepted', async () => {
  fresh();
  await submit(WORKER_A);

  // The identity check is switched on outside the unit-test environment; build one app the way production does.
  process.env.NODE_ENV = 'production';
  process.env.INTERNAL_AUTH_SECRET = 'k'.repeat(40);
  const strict = createApp({ query, autoApprove: false, sanctions }).listen(0);
  process.env.NODE_ENV = 'test';
  try {
    const url = `http://127.0.0.1:${(strict.address() as AddressInfo).port}`;
    const forged = { 'x-user-id': OWNER_A, 'x-user-role': 'admin' };
    assert.equal((await fetch(`${url}/${WORKER_A}`, { headers: forged })).status, 401);

    const { stampIdentity } = await import('@funti3r/shared-utils');
    const signed: Record<string, string | undefined> = { 'x-user-id': WORKER_A, 'x-user-role': 'worker' };
    stampIdentity(signed);
    const res = await fetch(`${url}/${WORKER_A}`, { headers: signed as Record<string, string> });
    assert.equal(res.status, 200);

    // Tampering with a signed request (a worker trying to become an admin) breaks the signature.
    signed['x-user-role'] = 'admin';
    assert.equal((await fetch(`${url}/${WORKER_A}`, { headers: signed as Record<string, string> })).status, 401);

    // No identity at all is anonymous: internal calls such as the payment service's status check still work.
    assert.equal((await fetch(`${url}/${WORKER_A}/status`)).status, 200);
  } finally {
    strict.close();
  }
});

test('a malformed user id is a 400 (not a database error) on every route that takes one', async () => {
  fresh();
  for (const [method, path] of [['GET', '/nope'], ['GET', '/nope/status'], ['GET', '/nope/events'], ['POST', '/nope/approve'], ['POST', '/nope/reject']]) {
    assert.equal((await call(method, path, admin)).status, 400, `${method} ${path}`);
  }
  assert.equal((await call('POST', '/submit', worker(WORKER_A), { userId: "x'; --", identity: { fullName: 'A B' } })).status, 400);
});

test('a decision and its audit event commit together: if the trail cannot be written, the record does not change', async () => {
  fresh();
  await submit(WORKER_A);
  assert.equal(records[WORKER_A].status, 'pending');

  // A transaction in miniature: snapshot, run, and put everything back if anything threw.
  const inTransaction = async <T,>(fn: (q: typeof query) => Promise<T>): Promise<T> => {
    const saved = { records: structuredClone(records), events: structuredClone(events) };
    try {
      return await fn(query);
    } catch (err) {
      records = saved.records;
      events = saved.events;
      throw err;
    }
  };
  const app = createApp({ query, autoApprove: false, sanctions, inTransaction }).listen(0);
  try {
    const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    failAuditWrites = true;
    const res = await fetch(`${url}/${WORKER_A}/approve`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user-id': ADMIN, 'x-user-role': 'admin' }, body: '{}' });
    assert.equal(res.status, 500);
    assert.equal(records[WORKER_A].status, 'pending', 'the approval was rolled back');
    assert.equal(events.some((e) => e.action === 'approved'), false);

    failAuditWrites = false;
    assert.equal((await fetch(`${url}/${WORKER_A}/approve`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user-id': ADMIN, 'x-user-role': 'admin' }, body: '{}' })).status, 200);
    assert.equal(records[WORKER_A].status, 'approved');
  } finally {
    failAuditWrites = false;
    app.close();
  }
});

// ── Platform admin: masked by default, full record only through an audited reveal ──

test('a platform admin sees identifying numbers masked, everything needed to review in the clear', async () => {
  fresh();
  await submit(WORKER_A);
  const body = await (await call('GET', `/${WORKER_A}`, admin)).json() as any;
  assert.equal(body.masked, true);
  assert.equal(body.identity.idNumber, '•••• 9087');
  assert.equal(body.bankAccount.accountNumber, '•••• 7890');
  assert.equal(body.identity.fullName, 'Thandi Nkosi');
  assert.equal(audits.length, 0); // a masked look is not a reveal
});

test('a reveal needs a platform admin and a reason, and is recorded before anything is shown', async () => {
  fresh();
  await submit(WORKER_A);
  for (const who of [enterprise(OWNER_A), worker(WORKER_A)]) {
    assert.equal((await call('POST', `/${WORKER_A}/reveal`, who, { reason: 'x' })).status, 403);
  }
  assert.equal((await call('POST', `/${WORKER_A}/reveal`, admin, { reason: '  ' })).status, 400);
  assert.equal(audits.length, 0);

  const res = await call('POST', `/${WORKER_A}/reveal`, admin, { reason: 'Sanctions match: comparing ID numbers' });
  assert.equal(res.status, 200);
  const body = await res.json() as any;
  assert.equal(body.masked, false);
  assert.equal(body.identity.idNumber, '8001015009087');
  assert.deepEqual(audits, [{
    actorId: ADMIN, actorRole: 'admin', action: 'kyc.revealed', entityType: 'user', entityId: WORKER_A,
    detail: { reason: 'Sanctions match: comparing ID numbers' },
  }]);
});

test('when the reveal cannot be recorded, nothing is revealed', async () => {
  fresh();
  await submit(WORKER_A);
  failAudit = true;
  const res = await call('POST', `/${WORKER_A}/reveal`, admin, { reason: 'checking' });
  assert.equal(res.status, 503);
  assert.ok(!JSON.stringify(await res.json()).includes('8001015009087'));
});

// ── The KYC review queue ──

test('the review queue is for platform admins only', async () => {
  fresh();
  for (const who of [worker(WORKER_A), enterprise(OWNER_A)]) {
    assert.equal((await call('GET', '/queue', who)).status, 403);
  }
});

test('the queue lists who is waiting, oldest first, without their submission; other tabs come newest first', async () => {
  fresh();
  records[WORKER_B] = { id: 'r2', user_id: WORKER_B, status: 'pending', data: { identity: { idNumber: 'X' } }, sanctions_status: 'clear', created_at: '2026-11-02' };
  records[WORKER_A] = { id: 'r1', user_id: WORKER_A, status: 'pending', data: { identity: { idNumber: 'Y' } }, sanctions_status: 'flagged', created_at: '2026-11-01' };
  records[OWNER_A] = { id: 'r3', user_id: OWNER_A, status: 'rejected', data: {}, sanctions_status: 'clear', created_at: '2026-11-03' };

  const body = await (await call('GET', '/queue?status=nonsense', admin)).json() as any; // unknown status: the pending tab
  assert.equal(body.status, 'pending');
  assert.equal(body.total, 2);
  assert.deepEqual(body.queue.map((r: any) => r.user_id), [WORKER_A, WORKER_B]);
  assert.ok(body.queue.every((r: any) => !('data' in r)));
  assert.doesNotMatch(queueSql, /\bdata\b/);

  const rejected = await (await call('GET', '/queue?status=rejected', admin)).json() as any;
  assert.deepEqual(rejected.queue.map((r: any) => r.user_id), [OWNER_A]);
  assert.match(queueSql, /submitted_at DESC/);
});

test('a KYC decision casts its status parameter, which real Postgres needs to accept the statement', async () => {
  // Without the casts Postgres refuses the update ("inconsistent types deduced for parameter $1": the column is varchar,
  // the comparisons text), so every approve and reject failed. This fake database can't see that, so pin the casts.
  fresh();
  await submit(WORKER_A);
  assert.equal((await call('POST', `/${WORKER_A}/approve`, admin, { reason: 'checked' })).status, 200);
  assert.doesNotMatch(decisionSql, /\$1(?!::text)/);
});

