import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as db from '@funti3r/database';
import * as stellar from '../lib/stellar.js';
import { notifyScheduleRun, warnUnderfundedSchedules } from '../lib/scheduleAlerts.js';

vi.mock('../lib/fx.js', () => ({
  amountToUsd: vi.fn(async (_code: string, amount: number) => amount),
  getXlmUsd: vi.fn(async () => 0.1),
}));

const query = vi.mocked(db.query);
const held = vi.mocked(stellar.balancesHeld);
const xlm = vi.mocked(stellar.spendableXlm);
const sent = () => query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO notifications'));
const marked = () => query.mock.calls.filter(([sql]) => String(sql).includes('funding_warned_for = next_run_at'));

describe('notifyScheduleRun', () => {
  beforeEach(() => { query.mockReset(); query.mockResolvedValue({ rows: [] } as never); });

  it('says nothing about a run that paid everyone', async () => {
    await notifyScheduleRun({ id: 's1', enterpriseId: 'e1', name: 'Monthly' }, 'success');
    expect(sent()).toHaveLength(0);
  });

  it('tells the employer a run failed and why', async () => {
    await notifyScheduleRun({ id: 's1', enterpriseId: 'e1', name: 'Monthly' }, 'failed', 'Worker KYC not verified (2)');
    expect(sent()).toHaveLength(1);
    expect(sent()[0][1]).toEqual(['e1', 'schedule_run_failed', 'Scheduled payroll failed',
      '"Monthly" did not pay anyone: Worker KYC not verified (2)', 'schedule', 's1']);
  });

  it('tells the employer a run only partly paid', async () => {
    await notifyScheduleRun({ id: 's1', enterpriseId: 'e1', name: 'Monthly' }, 'partial');
    expect(sent()[0][1]).toEqual(expect.arrayContaining(['schedule_run_partial', '"Monthly" did not pay everyone.']));
  });
});

describe('warnUnderfundedSchedules', () => {
  const due = (total: string) => ({
    rows: [{ enterprise_id: 'e1', public_key: 'GCOMPANY', schedule_ids: ['s1', 's2'], names: ['Monthly', 'Bonus'], total_usd: total }],
  });
  beforeEach(() => {
    query.mockReset();
    held.mockReset();
    xlm.mockReset();
    held.mockResolvedValue([]);
    xlm.mockResolvedValue(0);
  });

  it('warns once, naming the runs and the shortfall, and marks them so the next check skips them', async () => {
    query.mockResolvedValueOnce(due('500.00') as never).mockResolvedValue({ rows: [] } as never);
    held.mockResolvedValue([{ asset: 'USDC', amount: 120 }]);
    xlm.mockResolvedValue(500); // 500 XLM at $0.10 = $50, so $170 in all

    await warnUnderfundedSchedules();

    expect(sent()).toHaveLength(1);
    expect(sent()[0][1]).toEqual(expect.arrayContaining(['e1', 'schedule_underfunded']));
    expect(String(sent()[0][1]![3])).toContain('"Monthly", "Bonus"');
    expect(String(sent()[0][1]![3])).toContain('$500.00');
    expect(String(sent()[0][1]![3])).toContain('$170.00');
    expect(marked()[0][1]).toEqual([['s1', 's2']]);
  });

  it('stays quiet when the wallet covers the runs', async () => {
    query.mockResolvedValueOnce(due('100.00') as never).mockResolvedValue({ rows: [] } as never);
    held.mockResolvedValue([{ asset: 'USDC', amount: 100 }]);

    await warnUnderfundedSchedules();

    expect(sent()).toHaveLength(0);
    expect(marked()).toHaveLength(0);
  });

  it('skips a company whose balance cannot be read, leaving it to warn next check', async () => {
    query.mockResolvedValueOnce(due('100.00') as never).mockResolvedValue({ rows: [] } as never);
    held.mockRejectedValue(new Error('Horizon down'));

    await warnUnderfundedSchedules();

    expect(sent()).toHaveLength(0);
    expect(marked()).toHaveLength(0);
  });

  it('only looks at runs not yet warned about, due within a day', async () => {
    query.mockResolvedValue({ rows: [] } as never);
    await warnUnderfundedSchedules();
    const sql = String(query.mock.calls[0][0]);
    expect(sql).toContain("INTERVAL '24 hours'");
    expect(sql).toContain('funding_warned_for IS DISTINCT FROM s.next_run_at');
  });
});
