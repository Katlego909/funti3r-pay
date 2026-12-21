/**
 * Tells employers about payroll problems before and after they happen: a scheduled run that failed or only partly
 * paid, and a wallet that cannot cover the runs due in the next day. In-app notifications, best-effort: an alert
 * never changes a run's outcome.
 */
import { notify, query } from '@funti3r/database';
import { createLogger } from '@funti3r/shared-utils';
import { amountToUsd, getXlmUsd } from './fx.js';
import { balancesHeld, spendableXlm } from './stellar.js';

const logger = createLogger('ScheduleAlerts');

/** How far ahead a run is checked against the wallet. */
const WARN_WINDOW_HOURS = 24;

export async function notifyScheduleRun(
  s: { id: string; enterpriseId: string; name: string },
  runStatus: 'success' | 'partial' | 'failed',
  error?: string,
): Promise<void> {
  if (runStatus === 'success') return;
  const failed = runStatus === 'failed';
  await notify({
    userId: s.enterpriseId,
    type: failed ? 'schedule_run_failed' : 'schedule_run_partial',
    title: failed ? 'Scheduled payroll failed' : 'Scheduled payroll only partly paid',
    body: `"${s.name}" ${failed ? 'did not pay anyone' : 'did not pay everyone'}${error ? `: ${error.slice(0, 200)}` : '.'}`,
    entityType: 'schedule',
    entityId: s.id,
  });
}

/** What the company could pay out now, in USD: issued assets it holds plus spendable XLM at the live price. */
async function fundsUsd(publicKey: string): Promise<number> {
  let total = 0;
  for (const h of await balancesHeld(publicKey)) {
    if (h.asset !== 'XLM') total += await amountToUsd(h.asset, h.amount);
  }
  const xlm = await spendableXlm(publicKey);
  if (xlm > 0) total += xlm * (await getXlmUsd());
  return total;
}

/**
 * For each company with runs due in the next day, compares the wallet with what those runs will pay and warns once
 * per run when it falls short. A company whose balance or prices cannot be read is skipped until the next check.
 */
export async function warnUnderfundedSchedules(): Promise<void> {
  const due = await query<{ enterprise_id: string; public_key: string | null; schedule_ids: string[]; names: string[]; total_usd: string }>(
    `SELECT s.enterprise_id, u.stellar_public_key AS public_key,
            array_agg(s.id) AS schedule_ids, array_agg(s.name ORDER BY s.next_run_at) AS names,
            sum(i.total) AS total_usd
       FROM payment_schedules s
       JOIN users u ON u.id = s.enterprise_id
       JOIN (SELECT schedule_id, sum(amount_usd) AS total FROM payment_schedule_items GROUP BY schedule_id) i ON i.schedule_id = s.id
      WHERE s.status = 'active' AND s.next_run_at > NOW() AND s.next_run_at <= NOW() + INTERVAL '${WARN_WINDOW_HOURS} hours'
        AND s.funding_warned_for IS DISTINCT FROM s.next_run_at
      GROUP BY s.enterprise_id, u.stellar_public_key`,
  );

  for (const c of due.rows) {
    if (!c.public_key) continue;
    try {
      const needed = Number(c.total_usd);
      const have = await fundsUsd(c.public_key);
      if (have >= needed) continue;
      await notify({
        userId: c.enterprise_id,
        type: 'schedule_underfunded',
        title: 'Add funds for upcoming payroll',
        body: `${c.names.map((n) => `"${n}"`).join(', ')} will pay about $${needed.toFixed(2)} in the next ${WARN_WINDOW_HOURS} hours, but your wallet holds about $${have.toFixed(2)}. Add funds so it can run.`,
        entityType: 'schedule',
        entityId: c.schedule_ids[0],
      });
      await query(`UPDATE payment_schedules SET funding_warned_for = next_run_at WHERE id = ANY($1::uuid[])`, [c.schedule_ids]);
    } catch (err) {
      logger.warn('Could not check a company\'s funding for its upcoming payroll', { enterpriseId: c.enterprise_id, error: String(err) });
    }
  }
}
