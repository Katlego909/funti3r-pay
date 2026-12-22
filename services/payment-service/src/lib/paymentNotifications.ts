import { notify, query } from '@funti3r/database';

/** Who paid and what they wrote with it. Empty when it cannot be read: the notification still goes out. */
async function paymentContext(paymentId: string): Promise<{ company?: string; memo?: string }> {
  try {
    const r = await query<{ company_name: string | null; description: string | null }>(
      `SELECT e.company_name, p.description FROM payments p
         LEFT JOIN enterprises e ON e.user_id = p.enterprise_id WHERE p.id = $1`,
      [paymentId],
    );
    return { company: r.rows[0]?.company_name ?? undefined, memo: r.rows[0]?.description ?? undefined };
  } catch {
    return {};
  }
}

/** An amount as a person reads it: cents for currencies, all of Stellar's places for XLM. */
const readable = (amount: number | string, asset: string): string =>
  `${Number(amount).toLocaleString('en-US', { maximumFractionDigits: asset === 'XLM' ? 7 : 2 })} ${asset}`;

/**
 * Tells both sides a payout landed (or is waiting to be claimed). Best-effort: a notification failure never changes
 * the payment's outcome. Shared by the payout path and the watchdog that settles submissions after the fact.
 */
export async function notifyPaymentSettled(p: {
  paymentId: string; enterpriseId: string; workerId: string; workerEmail: string;
  amount: number | string; asset: string; status: 'completed' | 'pending_claim'; claimableXlm?: string | null;
}): Promise<void> {
  const send = (userId: string, type: string, title: string, body: string): Promise<void> =>
    notify({ userId, type, title, body, entityType: 'payment', entityId: p.paymentId });
  if (p.status === 'completed') {
    const { company, memo } = await paymentContext(p.paymentId);
    const sum = readable(p.amount, p.asset);
    const note = memo ? ` “${memo}”` : '';
    await Promise.all([
      send(p.enterpriseId, 'payment_completed', 'Payment sent', `${sum} to ${p.workerEmail} was settled.${note}`),
      send(p.workerId, 'payment_received', 'Payment received', `${company ?? 'Your employer'} paid you ${sum}.${note}`),
    ]);
  } else {
    await Promise.all([
      send(p.enterpriseId, 'payment_pending_claim', 'Payment pending claim', `Payment to ${p.workerEmail} is pending — they need to set up a trustline to receive ${p.asset}.`),
      send(p.workerId, 'payment_pending_claim', 'Payment waiting for you',
        p.claimableXlm ? `A payment of ${p.claimableXlm} XLM is held for you. Set up your wallet to claim it.` : 'A payment is held for you. Set up your wallet to claim it.'),
    ]);
  }
}
