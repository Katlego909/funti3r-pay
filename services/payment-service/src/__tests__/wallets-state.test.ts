import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { query } from '@funti3r/database';
import * as stellar from '../lib/stellar.js';
import app from '../app.js';
import { createQueryMock, WORKER_ID } from './helpers.js';

const withWorker = {
  match: /^SELECT stellar_public_key, role FROM users WHERE id = \$1$/,
  handler: () => ({ rows: [{ stellar_public_key: 'GWORKERWALLET', role: 'worker' }] }),
};
const read = () => request(app).get(`/wallets/${WORKER_ID}`).set({ 'x-user-id': WORKER_ID, 'x-user-role': 'worker' });

beforeEach(() => {
  vi.mocked(query).mockReset().mockImplementation(createQueryMock([withWorker]));
  vi.mocked(stellar.getAccountBalance).mockReset();
});

describe('GET /wallets/:userId account state', () => {
  it('says the account is on the network when Horizon knows it', async () => {
    vi.mocked(stellar.getAccountBalance).mockResolvedValue([]);
    expect((await read()).body.activated).toBe(true);
  });

  it('says a never-paid address has no account yet', async () => {
    vi.mocked(stellar.getAccountBalance).mockRejectedValue(Object.assign(new Error('Not Found'), { response: { status: 404 } }));
    const res = await read();
    expect(res.body).toMatchObject({ address: 'GWORKERWALLET', balances: [], activated: false });
  });

  it('claims neither when Horizon cannot be reached', async () => {
    vi.mocked(stellar.getAccountBalance).mockRejectedValue(new Error('ECONNRESET'));
    const res = await read();
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('activated');
  });
});
