import type { AppNotification } from '../api/notifications.js';

export type NotificationKind = 'money' | 'problem' | 'escrow' | 'team' | 'security';

/** Types that mean something went wrong or needs action, whatever they are about. */
const PROBLEMS = new Set(['payment_failed', 'schedule_run_failed', 'schedule_run_partial', 'schedule_underfunded', 'escrow_work_rejected']);

export function notificationKind(type: string): NotificationKind {
  if (PROBLEMS.has(type)) return 'problem';
  if (type.startsWith('escrow_')) return 'escrow';
  if (type.startsWith('passkey_')) return 'security';
  if (type === 'worker_joined' || type === 'member_joined') return 'team';
  return 'money';
}

/**
 * Where clicking a notification goes: the page that shows the thing, with `?open=` naming the thing where that page
 * can open it. Null when there is nowhere to go.
 */
export function notificationTarget(n: Pick<AppNotification, 'type' | 'entity_type' | 'entity_id'>, role: string): string | null {
  if (n.type.startsWith('passkey_')) return '/profile';
  // Money is added from the company's profile, which is what an underfunded payroll needs.
  if (n.type === 'schedule_underfunded') return '/profile';
  const open = (path: string): string => (n.entity_id ? `${path}?open=${encodeURIComponent(n.entity_id)}` : path);
  const isWorker = role === 'worker';
  switch (n.entity_type) {
    case 'payment': return open('/payments');
    case 'escrow': return open(isWorker ? '/wallet' : '/escrows');
    case 'schedule': return isWorker ? null : open('/schedules');
    case 'worker': return isWorker ? null : open('/workers');
    case 'enterprise_member': return isWorker ? null : '/settings';
    default: return null;
  }
}
