import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { query } from '@funti3r/database';
import * as stellar from '../lib/stellar.js';
import app from '../app.js';
import { createQueryMock, ENTERPRISE_ID, WORKER_ID } from './helpers.js';

const COMPANY_ADDRESS = 'GCOMPANYWALLETXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';
const withCompanyKeys = {
  match: /^SELECT stellar_public_key, stellar_secret_key FROM users WHERE id = \$1$/,
  handler: () => ({ rows: [{ stellar_public_key: COMPANY_ADDRESS, stellar_secret_key: 'SCOMPANYSECRETXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX' }] }),
};
const asEnterprise = { 'x-user-id': ENTERPRISE_ID, 'x-user-role': 'enterprise' };

beforeEach(() => {
  vi.mocked(query).mockReset();
  vi.mocked(stellar.activateAccount).mockReset().mockResolvedValue({ created: true, hash: 'tx-activate' });
  vi.mocked(stellar.getAccountBalance).mockReset().mockResolvedValue([]);
});

describe('GET /wallets/company/deposit', () => {
  it('creates the company account with a USDC trustline and says where to send money', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([withCompanyKeys]));

    const res = await request(app).get('/wallets/company/deposit').set(asEnterprise);

    expect(res.status).toBe(200);
    expect(res.body.address).toBe(COMPANY_ADDRESS);
    expect(res.body.network).toBe('testnet');
    expect(res.body.assets.map((a: { code: string }) => a.code)).toEqual(['USDC', 'XLM']);
    expect(res.body.assets[0].issuer).toEqual(expect.any(String));
    expect(stellar.activateAccount).toHaveBeenCalledTimes(1);
    const [, trustlines] = vi.mocked(stellar.activateAccount).mock.calls[0];
    expect(trustlines).toEqual([{ code: 'USDC', issuer: res.body.assets[0].issuer }]);
  });

  it('is safe to call again: an existing account is only checked, not recreated', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([withCompanyKeys]));
    vi.mocked(stellar.activateAccount).mockResolvedValue({ created: false });

    const res = await request(app).get('/wallets/company/deposit').set(asEnterprise);

    expect(res.status).toBe(200);
    expect(res.body.address).toBe(COMPANY_ADDRESS);
  });

  it('refuses workers and anonymous callers without touching the network', async () => {
    const worker = await request(app).get('/wallets/company/deposit').set({ 'x-user-id': WORKER_ID, 'x-user-role': 'worker' });
    const anonymous = await request(app).get('/wallets/company/deposit');

    expect(worker.status).toBe(403);
    expect(anonymous.status).toBe(403);
    expect(stellar.activateAccount).not.toHaveBeenCalled();
  });

  it('answers 400 when the company has no wallet keys', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([{ match: withCompanyKeys.match, handler: () => ({ rows: [] }) }]));

    const res = await request(app).get('/wallets/company/deposit').set(asEnterprise);

    expect(res.status).toBe(400);
    expect(stellar.activateAccount).not.toHaveBeenCalled();
  });

  it('still answers with the address when the balance lookup fails', async () => {
    vi.mocked(query).mockImplementation(createQueryMock([withCompanyKeys]));
    vi.mocked(stellar.getAccountBalance).mockRejectedValue(new Error('horizon down'));

    const res = await request(app).get('/wallets/company/deposit').set(asEnterprise);

    expect(res.status).toBe(200);
    expect(res.body.balances).toEqual([]);
  });
});
