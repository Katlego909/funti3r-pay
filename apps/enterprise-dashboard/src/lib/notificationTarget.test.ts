import { describe, expect, it } from 'vitest';
import { notificationKind, notificationTarget } from './notificationTarget.js';

const n = (type: string, entity_type: string | null = null, entity_id: string | null = 'id-1') => ({ type, entity_type, entity_id });

describe('notificationTarget', () => {
  it('opens the thing itself', () => {
    expect(notificationTarget(n('payment_received', 'payment'), 'worker')).toBe('/payments?open=id-1');
    expect(notificationTarget(n('worker_joined', 'worker'), 'enterprise')).toBe('/workers?open=id-1');
    expect(notificationTarget(n('schedule_run_failed', 'schedule'), 'enterprise')).toBe('/schedules?open=id-1');
  });

  it('sends each side of an escrow to its own page', () => {
    expect(notificationTarget(n('escrow_work_rejected', 'escrow'), 'worker')).toBe('/wallet?open=id-1');
    expect(notificationTarget(n('escrow_work_submitted', 'escrow'), 'enterprise')).toBe('/escrows?open=id-1');
  });

  it('goes where the fix is made', () => {
    expect(notificationTarget(n('schedule_underfunded', 'schedule'), 'enterprise')).toBe('/profile');
    expect(notificationTarget(n('passkey_added'), 'worker')).toBe('/profile');
  });

  it('goes nowhere rather than to a page the role does not have', () => {
    expect(notificationTarget(n('worker_joined', 'worker'), 'worker')).toBeNull();
    expect(notificationTarget(n('something_new'), 'worker')).toBeNull();
  });

  it('marks failures apart from good news', () => {
    expect(notificationKind('payment_failed')).toBe('problem');
    expect(notificationKind('payment_received')).toBe('money');
  });
});
