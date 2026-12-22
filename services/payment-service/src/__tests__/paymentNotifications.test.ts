import { describe, it, expect, vi, beforeEach } from 'vitest';
import { notify, query } from '@funti3r/database';
import { notifyPaymentSettled } from '../lib/paymentNotifications.js';

vi.mock('@funti3r/database', () => ({ notify: vi.fn(), query: vi.fn() }));

const paid = {
  paymentId: 'pay-1', enterpriseId: 'ent-1', workerId: 'wkr-1', workerEmail: 'w@example.com',
  amount: '88.6333950', asset: 'ZAR', status: 'completed' as const,
};
const bodies = () => vi.mocked(notify).mock.calls.map(([n]) => n.body);

beforeEach(() => {
  vi.mocked(notify).mockReset();
  vi.mocked(query).mockReset();
});

describe('payment notifications', () => {
  it('name the company, round to cents and carry the memo', async () => {
    vi.mocked(query).mockResolvedValue({ rows: [{ company_name: 'Acme Ltd', description: 'June salary' }] } as never);
    await notifyPaymentSettled(paid);
    expect(bodies()).toEqual([
      '88.63 ZAR to w@example.com was settled. “June salary”',
      'Acme Ltd paid you 88.63 ZAR. “June salary”',
    ]);
  });

  it('are still sent when who paid cannot be read', async () => {
    vi.mocked(query).mockRejectedValue(new Error('down'));
    await notifyPaymentSettled({ ...paid, amount: 0.1234567, asset: 'XLM' });
    expect(bodies()[1]).toBe('Your employer paid you 0.1234567 XLM.');
  });
});
