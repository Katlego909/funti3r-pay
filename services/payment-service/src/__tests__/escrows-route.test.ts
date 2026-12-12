import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import axios from 'axios';
import { query } from '@funti3r/database';
import { ExternalServiceError } from '@funti3r/shared-utils';
import * as escrow from '../lib/escrow.js';
import { ensureCleared, screenEmployer, ComplianceBlockedError } from '../lib/clearance.js';
import app from '../app.js';
import { createQueryMock, WORKER_ID, ENTERPRISE_ID, ADMIN_ID, MEMBER_ID } from './helpers.js';

const ESCROW_ID = 'escrow-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

const enterpriseHeaders = { 'x-user-id': ENTERPRISE_ID, 'x-user-role': 'enterprise' };
const workerHeaders = { 'x-user-id': WORKER_ID, 'x-user-role': 'worker' };

// ── Query handlers specific to the escrow routes ─────────────────────────────

const HANDLER_WORKER_LOOKUP = {
  match: /SELECT stellar_public_key, stellar_secret_key, email FROM users/,
  handler: () => ({ rows: [{ stellar_public_key: 'GDESTWORKERPUBLICKEYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', email: 'worker@test.com' }] }),
};

const HANDLER_SECRET = {
  match: /^SELECT stellar_secret_key FROM users/,
  handler: () => ({ rows: [{ stellar_secret_key: 'SFAKESECRETXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX' }] }),
};

/** The write-ahead creation row (lib/escrowCreation.ts): remembers what was inserted and reads it back. */
function creationStore() {
  let row: Record<string, unknown> | undefined;
  return [
    {
      match: /INSERT INTO escrow_creations/,
      handler: (p: unknown[]) => {
        row = { id: CREATION_ID, enterprise_id: p[0], worker_id: p[1], contract_address: p[2], milestones: JSON.parse(p[3] as string), expires_at: p[4], status: 'pending', escrow_id: null };
        return { rows: [{ id: CREATION_ID }] };
      },
    },
    { match: /SELECT \* FROM escrow_creations WHERE id = \$1 FOR UPDATE/, handler: () => ({ rows: row ? [row] : [] }) },
    { match: /UPDATE escrow_creations SET tx_hash/, handler: () => ({ rows: [{ id: CREATION_ID }] }) },
  ];
}
const CREATION_ID = '77777777-7777-4777-8777-777777777777';

const HANDLER_ESCROW_INSERT = {
  match: /INSERT INTO escrows/,
  handler: () => ({ rows: [{ id: ESCROW_ID }] }),
};

/** Escrow row as the enterprise-scoped SELECTs return it. */
function escrowRowHandler(overrides: Record<string, unknown> = {}) {
  return {
    match: /FROM escrows\s+WHERE id = \$1 AND enterprise_id|FROM escrows WHERE id = \$1 AND enterprise_id/,
    handler: () => ({
      rows: [{
        id: ESCROW_ID, worker_id: WORKER_ID, enterprise_id: ENTERPRISE_ID,
        onchain_escrow_id: '0', status: 'active',
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
        ...overrides,
      }],
    }),
  };
}

const HANDLER_WORKER_PUBKEY = {
  match: /^SELECT stellar_public_key FROM users WHERE id/,
  handler: () => ({ rows: [{ stellar_public_key: 'GDESTWORKERPUBLICKEYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX' }] }),
};

const HANDLER_ESCROW_BY_WORKER = {
  match: /FROM escrows WHERE id = \$1 AND worker_id/,
  handler: () => ({
    rows: [{ id: ESCROW_ID, enterprise_id: ENTERPRISE_ID, onchain_escrow_id: '0', status: 'active' }],
  }),
};

function milestoneHandler(status: string, amount = '25') {
  return {
    match: /FROM escrow_milestones WHERE escrow_id = \$1 AND idx/,
    handler: () => ({ rows: [{ status, amount }] }),
  };
}

beforeEach(() => {
  vi.mocked(query).mockReset().mockImplementation(createQueryMock([]));
  vi.mocked(axios.get).mockReset().mockResolvedValue({ data: { status: 'verified' } });
  vi.mocked(escrow.createEscrow).mockReset();
  vi.mocked(escrow.approveMilestone).mockReset();
  vi.mocked(escrow.claimMilestone).mockReset();
  vi.mocked(escrow.refundEscrow).mockReset();
  vi.mocked(ensureCleared).mockReset().mockResolvedValue({ cleared: true });
  vi.mocked(escrow.setFrozen).mockReset();
});

// ── POST /escrows ─────────────────────────────────────────────────────────────

describe('POST /escrows — authorization and validation', () => {
  it('403s for worker role', async () => {
    const res = await request(app).post('/escrows').set(workerHeaders)
      .send({ idempotencyKey: 'test-key', workerId: WORKER_ID, milestones: [{ amount: 10 }], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect(res.status).toBe(403);
  });

  it('403s for a company member — escrow funding is owner/admin-only', async () => {
    const res = await request(app).post('/escrows')
      .set({ 'x-user-id': MEMBER_ID, 'x-user-role': 'enterprise' })
      .send({ idempotencyKey: 'test-key', workerId: WORKER_ID, milestones: [{ amount: 10 }], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/owners and admins/);
  });

  it('400s on empty milestones and on a past expiry', async () => {
    const noMilestones = await request(app).post('/escrows').set(enterpriseHeaders)
      .send({ idempotencyKey: 'test-key', workerId: WORKER_ID, milestones: [], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect(noMilestones.status).toBe(400);

    const pastExpiry = await request(app).post('/escrows').set(enterpriseHeaders)
      .send({ idempotencyKey: 'test-key', workerId: WORKER_ID, milestones: [{ amount: 10 }], expiresAt: '2020-01-01' });
    expect(pastExpiry.status).toBe(400);
  });

  it('creates on-chain then mirrors escrow + milestones into the DB (admin allowed)', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      HANDLER_WORKER_LOOKUP, HANDLER_SECRET, HANDLER_ESCROW_INSERT, ...creationStore(),
    ]));
    vi.mocked(escrow.createEscrow).mockResolvedValue({ escrowId: 0n, hash: 'tx-escrow-create' });

    const res = await request(app).post('/escrows')
      .set({ 'x-user-id': ADMIN_ID, 'x-user-role': 'enterprise' })
      .send({
        idempotencyKey: 'test-key',
        workerId: WORKER_ID,
        milestones: [{ description: 'Design', amount: 25 }, { description: 'Build', amount: 40 }],
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: ESCROW_ID, onchainEscrowId: '0', txHash: 'tx-escrow-create' });
    expect(escrow.createEscrow).toHaveBeenCalledTimes(1);
    // Both milestone rows inserted in one statement.
    const milestoneInsert = vi.mocked(query).mock.calls.find(([sql]) => /INSERT INTO escrow_milestones/.test(sql));
    expect(milestoneInsert?.[1]).toHaveLength(8); // 2 rows × 4 params
  });

  const createEscrowRequest = () => request(app).post('/escrows').set(enterpriseHeaders)
    .send({ idempotencyKey: 'test-key', workerId: WORKER_ID, milestones: [{ amount: 10 }], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });

  it('502s with a plain message when the contract call fails on-chain', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      HANDLER_WORKER_LOOKUP, HANDLER_SECRET, ...creationStore(),
    ]));
    vi.mocked(escrow.createEscrow).mockRejectedValue(
      new ExternalServiceError('Stellar', 'The escrow transaction failed on-chain', 'escrow_failed'),
    );

    const res = await createEscrowRequest();

    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ error: 'The escrow transaction failed on-chain', code: 'escrow_failed' });
  });

  it('500s without leaking the message when an unexpected error escapes', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      HANDLER_WORKER_LOOKUP, HANDLER_SECRET, ...creationStore(),
    ]));
    vi.mocked(escrow.createEscrow).mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432'));

    const res = await createEscrowRequest();

    expect(res.status).toBe(500);
    expect(res.body.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED/);
  });
});

// ── approve / claim ───────────────────────────────────────────────────────────

describe('milestone approve and claim', () => {
  it('enterprise approves a pending milestone', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      escrowRowHandler(), milestoneHandler('pending'), HANDLER_SECRET, HANDLER_WORKER_PUBKEY,
    ]));
    vi.mocked(escrow.approveMilestone).mockResolvedValue('tx-approve');

    const res = await request(app).post(`/escrows/${ESCROW_ID}/milestones/0/approve`).set(enterpriseHeaders);
    expect(res.status).toBe(200);
    expect(res.body.txHash).toBe('tx-approve');
    // The approval transaction is kept so it can be shown and linked later.
    const write = vi.mocked(query).mock.calls.find(([sql]) => /approve_tx_hash = COALESCE\(approve_tx_hash, \$3\)/.test(sql));
    expect(write?.[1]).toEqual([ESCROW_ID, 0, 'tx-approve']);
    // The mirror only moves forward: it must not undo what the reconciler already saw (a claim, a refund).
    expect(write?.[0]).toMatch(/status IN \('pending', 'approved', 'claimed'\)/);
    // ...and the approval is on the audit trail: who, what, which record, and the request it came in on.
    const audited = vi.mocked(query).mock.calls.find(([sql]) => /INSERT INTO audit_events/.test(sql));
    expect(audited?.[1]).toEqual([
      ENTERPRISE_ID, 'enterprise', 'escrow.milestone_approved', 'milestone', `${ESCROW_ID}:0`,
      JSON.stringify({ txHash: 'tx-approve' }), expect.any(String),
    ]);
  });

  it('409s approving a milestone that is not pending', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      escrowRowHandler(), milestoneHandler('approved'),
    ]));
    const res = await request(app).post(`/escrows/${ESCROW_ID}/milestones/0/approve`).set(enterpriseHeaders);
    expect(res.status).toBe(409);
    expect(escrow.approveMilestone).not.toHaveBeenCalled();
  });

  it('worker claims an approved milestone', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      HANDLER_ESCROW_BY_WORKER, milestoneHandler('approved'), HANDLER_SECRET, HANDLER_WORKER_PUBKEY,
    ]));
    vi.mocked(escrow.claimMilestone).mockResolvedValue('tx-claim');

    const res = await request(app).post(`/escrows/${ESCROW_ID}/milestones/0/claim`).set(workerHeaders);
    expect(res.status).toBe(200);
    expect(res.body.txHash).toBe('tx-claim');
    // Mirrors a claim the chain already paid; a milestone the reconciler saw refunded is never overwritten.
    const write = vi.mocked(query).mock.calls.find(([sql]) => /claim_tx_hash = COALESCE\(claim_tx_hash, \$3\)/.test(sql));
    expect(write?.[1]).toEqual([ESCROW_ID, 0, 'tx-claim']);
    expect(write?.[0]).toMatch(/status IN \('approved', 'claimed'\)/);
  });

  it('403s a claim from an enterprise account', async () => {
    const res = await request(app).post(`/escrows/${ESCROW_ID}/milestones/0/claim`).set(enterpriseHeaders);
    expect(res.status).toBe(403);
  });

  it('409s claiming a milestone that is not approved', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      HANDLER_ESCROW_BY_WORKER, milestoneHandler('pending'),
    ]));
    const res = await request(app).post(`/escrows/${ESCROW_ID}/milestones/0/claim`).set(workerHeaders);
    expect(res.status).toBe(409);
    expect(escrow.claimMilestone).not.toHaveBeenCalled();
  });
});

// ── compliance gate ───────────────────────────────────────────────────────────

describe('compliance gate', () => {
  const body = () => ({
    idempotencyKey: 'test-key',
    workerId: WORKER_ID,
    milestones: [{ amount: 10 }],
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });

  it('403s escrow creation and never touches the chain when the worker is blocked', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([HANDLER_WORKER_LOOKUP, HANDLER_SECRET, ...creationStore()]));
    vi.mocked(ensureCleared).mockRejectedValue(new ComplianceBlockedError('Worker is blocked pending compliance review (sanctions match)'));

    const res = await request(app).post('/escrows').set(enterpriseHeaders).send(body());
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'compliance_blocked' });
    expect(escrow.createEscrow).not.toHaveBeenCalled();
  });

  it('403s escrow creation and never touches the chain when the funding company is sanctioned', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([HANDLER_WORKER_LOOKUP, HANDLER_SECRET, ...creationStore()]));
    vi.mocked(screenEmployer).mockRejectedValueOnce(new ComplianceBlockedError('Your company is blocked pending compliance review (sanctions match)'));

    const res = await request(app).post('/escrows').set(enterpriseHeaders).send(body());
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'compliance_blocked' });
    expect(escrow.createEscrow).not.toHaveBeenCalled();
  });

  it('403s approving a milestone for a worker who is no longer cleared', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      escrowRowHandler(), milestoneHandler('pending'), HANDLER_SECRET, HANDLER_WORKER_PUBKEY,
    ]));
    vi.mocked(ensureCleared).mockRejectedValue(new ComplianceBlockedError('Worker KYC not verified'));

    const res = await request(app).post(`/escrows/${ESCROW_ID}/milestones/0/approve`).set(enterpriseHeaders);
    expect(res.status).toBe(403);
    expect(escrow.approveMilestone).not.toHaveBeenCalled();
  });

  it('re-screens at claim time: a flagged worker cannot claim an approved milestone', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      HANDLER_ESCROW_BY_WORKER, milestoneHandler('approved'), HANDLER_SECRET, HANDLER_WORKER_PUBKEY,
    ]));
    vi.mocked(ensureCleared).mockRejectedValue(new ComplianceBlockedError('Worker is blocked pending compliance review (sanctions match)'));

    const res = await request(app).post(`/escrows/${ESCROW_ID}/milestones/0/claim`).set(workerHeaders);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('compliance_blocked');
    expect(escrow.claimMilestone).not.toHaveBeenCalled();
  });

  it("maps the contract's own gate rejection (#11 NotCleared) to 403", async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      HANDLER_ESCROW_BY_WORKER, milestoneHandler('approved'), HANDLER_SECRET, HANDLER_WORKER_PUBKEY,
    ]));
    vi.mocked(escrow.claimMilestone).mockRejectedValue(new escrow.EscrowContractError(11, 'claim'));

    const res = await request(app).post(`/escrows/${ESCROW_ID}/milestones/0/claim`).set(workerHeaders);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'compliance_blocked', contractCode: 11 });
  });

  it('maps a business-rule contract rejection to 409', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      HANDLER_ESCROW_BY_WORKER, milestoneHandler('approved'), HANDLER_SECRET, HANDLER_WORKER_PUBKEY,
    ]));
    vi.mocked(escrow.claimMilestone).mockRejectedValue(new escrow.EscrowContractError(8, 'claim'));

    const res = await request(app).post(`/escrows/${ESCROW_ID}/milestones/0/claim`).set(workerHeaders);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('contract_rejected');
  });
});

// ── compliance freeze ─────────────────────────────────────────────────────────

describe('POST /escrows/:id/freeze', () => {
  const adminHeaders = { 'x-user-id': ADMIN_ID, 'x-user-role': 'admin' };

  it('403s anyone who is not a platform admin (enterprise owners cannot freeze their own escrow)', async () => {
    const res = await request(app).post(`/escrows/${ESCROW_ID}/freeze`).set(enterpriseHeaders).send({ frozen: true });
    expect(res.status).toBe(403);
    expect(escrow.setFrozen).not.toHaveBeenCalled();
  });

  it('freezes on-chain and mirrors the flag', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      { match: /SELECT onchain_escrow_id FROM escrows/, handler: () => ({ rows: [{ onchain_escrow_id: '3' }] }) },
    ]));
    vi.mocked(escrow.setFrozen).mockResolvedValue('tx-freeze');

    const res = await request(app).post(`/escrows/${ESCROW_ID}/freeze`).set(adminHeaders).send({ frozen: true, reason: 'Sanctions match under review' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ frozen: true, txHash: 'tx-freeze' });
    expect(escrow.setFrozen).toHaveBeenCalledWith(3n, true);
    // The reason is kept in the audit trail with the action.
    const audited = vi.mocked(query).mock.calls.find(([sql]) => /INSERT INTO audit_events/.test(String(sql)));
    expect(JSON.parse(String((audited?.[1] as unknown[])[5]))).toMatchObject({ reason: 'Sanctions match under review' });
  });

  it('refuses a freeze with no reason, before anything happens on-chain', async () => {
    vi.mocked(escrow.setFrozen).mockClear();
    const res = await request(app).post(`/escrows/${ESCROW_ID}/freeze`).set(adminHeaders).send({ frozen: true, reason: '  ' });
    expect(res.status).toBe(400);
    expect(escrow.setFrozen).not.toHaveBeenCalled();
  });

  it('400s a non-boolean frozen value', async () => {
    const res = await request(app).post(`/escrows/${ESCROW_ID}/freeze`).set(adminHeaders).send({ frozen: 'yes' });
    expect(res.status).toBe(400);
  });
});

describe('GET /escrows/my-clearance', () => {
  it('403s a non-worker', async () => {
    const res = await request(app).get('/escrows/my-clearance').set(enterpriseHeaders);
    expect(res.status).toBe(403);
  });

  it('reports a live clearance with its attestation hash', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      { match: /SELECT stellar_public_key FROM users/, handler: () => ({ rows: [{ stellar_public_key: 'GWORKER' }] }) },
    ]));
    const expiry = Math.floor(Date.now() / 1000) + 3600;
    vi.mocked(escrow.getClearance).mockResolvedValue({ expiry, attestation: 'ab'.repeat(32) });

    const res = await request(app).get('/escrows/my-clearance').set(workerHeaders);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ cleared: true, expiry, attestation: 'ab'.repeat(32) });
  });

  it('reports an expired or missing clearance as not cleared', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      { match: /SELECT stellar_public_key FROM users/, handler: () => ({ rows: [{ stellar_public_key: 'GWORKER' }] }) },
    ]));
    vi.mocked(escrow.getClearance).mockResolvedValue({ expiry: 1_000, attestation: 'cd'.repeat(32) });
    expect((await request(app).get('/escrows/my-clearance').set(workerHeaders)).body.cleared).toBe(false);

    vi.mocked(escrow.getClearance).mockResolvedValue(null);
    expect((await request(app).get('/escrows/my-clearance').set(workerHeaders)).body).toEqual({ cleared: false, expiry: null, attestation: null });
  });
});

describe('POST /escrows/:id/return-frozen', () => {
  const adminHeaders = { 'x-user-id': ADMIN_ID, 'x-user-role': 'admin' };
  const frozenRow = (over: Record<string, unknown> = {}) => ({
    match: /SELECT onchain_escrow_id, status, frozen, token_code FROM escrows/,
    handler: () => ({ rows: [{ onchain_escrow_id: '3', status: 'active', frozen: true, token_code: 'USDC', ...over }] }),
  });

  it('403s anyone who is not a platform admin', async () => {
    const res = await request(app).post(`/escrows/${ESCROW_ID}/return-frozen`).set(enterpriseHeaders).send({});
    expect(res.status).toBe(403);
    expect(escrow.returnFrozen).not.toHaveBeenCalled();
  });

  it('409s an escrow that is not frozen, without touching the chain', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([frozenRow({ frozen: false })]));
    const res = await request(app).post(`/escrows/${ESCROW_ID}/return-frozen`).set(adminHeaders).send({ reason: 'Confirmed sanctions hit' });
    expect(res.status).toBe(409);
    expect(escrow.returnFrozen).not.toHaveBeenCalled();
  });

  it('returns the unclaimed tranches on-chain and marks them refunded in the books', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([frozenRow()]));
    vi.mocked(escrow.returnFrozen).mockResolvedValue({ returnedStroops: 3_000_000_000n, hash: 'tx-return' });

    const res = await request(app).post(`/escrows/${ESCROW_ID}/return-frozen`).set(adminHeaders).send({ reason: 'Confirmed sanctions hit' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ returned: 300, tokenCode: 'USDC', txHash: 'tx-return' });
    expect(escrow.returnFrozen).toHaveBeenCalledWith(3n);
    expect(vi.mocked(query).mock.calls.some(([sql]) => /SET status = 'refunded'/.test(String(sql)))).toBe(true);
  });
});

// ── refund ────────────────────────────────────────────────────────────────────

describe('POST /escrows/:id/refund', () => {
  it('400s before expiry', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([escrowRowHandler()]));
    const res = await request(app).post(`/escrows/${ESCROW_ID}/refund`).set(enterpriseHeaders);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/not expired/);
    expect(escrow.refundEscrow).not.toHaveBeenCalled();
  });

  it('refunds after expiry and reports the XLM amount', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      escrowRowHandler({ expires_at: new Date(Date.now() - 60_000).toISOString() }),
      HANDLER_SECRET,
    ]));
    vi.mocked(escrow.refundEscrow).mockResolvedValue({ refundedStroops: 400_000_000n, hash: 'tx-refund' });

    const res = await request(app).post(`/escrows/${ESCROW_ID}/refund`).set(enterpriseHeaders);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ refunded: 40, txHash: 'tx-refund' });
    const write = vi.mocked(query).mock.calls.find(([sql]) => /refund_tx_hash = \$2/.test(sql));
    expect(write?.[1]).toEqual([ESCROW_ID, 'tx-refund']);
  });
});

// ── list ──────────────────────────────────────────────────────────────────────

describe('GET /escrows', () => {
  it('returns the company-scoped list with milestones for an enterprise', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([
      {
        match: /FROM escrows e/,
        handler: () => ({
          rows: [{
            id: ESCROW_ID, worker_id: WORKER_ID, worker_email: 'worker@test.com',
            onchain_escrow_id: '0', contract_address: 'CESCROW', token_code: 'XLM',
            total_amount: '65', status: 'active',
            expires_at: new Date().toISOString(), create_tx_hash: 'tx-escrow-create',
            created_at: new Date().toISOString(),
          }],
        }),
      },
      {
        match: /FROM escrow_milestones WHERE escrow_id = ANY/,
        handler: () => ({
          rows: [
            { escrow_id: ESCROW_ID, idx: 0, description: 'Design', amount: '25', status: 'claimed', approved_at: null, claimed_at: null, claim_tx_hash: 'tx-claim', approve_tx_hash: 'tx-approve', refund_tx_hash: null, cashout_at: null },
            { escrow_id: ESCROW_ID, idx: 1, description: 'Build', amount: '40', status: 'pending', approved_at: null, claimed_at: null, claim_tx_hash: null },
          ],
        }),
      },
    ]));

    const res = await request(app).get('/escrows').set(enterpriseHeaders);
    expect(res.status).toBe(200);
    expect(res.body.escrows).toHaveLength(1);
    expect(res.body.escrows[0]).toMatchObject({ total: 65, workerEmail: 'worker@test.com' });
    expect(res.body.escrows[0].milestones).toHaveLength(2);
    expect(res.body.escrows[0].milestones[0]).toMatchObject({ claimTxHash: 'tx-claim', approveTxHash: 'tx-approve', refundTxHash: null });
  });
});
