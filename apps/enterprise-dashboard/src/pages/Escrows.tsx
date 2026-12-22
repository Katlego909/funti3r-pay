import { useEffect, useRef, useState, FormEvent } from 'react';
import { Helmet } from 'react-helmet-async';
import { HiOutlineLockClosed, HiOutlineArrowTopRightOnSquare } from 'react-icons/hi2';
import { toast } from 'sonner';
import { api, apiErrorKind, apiErrorMessage, type ApiErrorKind } from '@funti3r/web-core';
import { listEscrows, createEscrow, approveMilestone, refundEscrow, type Escrow, type CreateEscrowPayload } from '../api/escrows.js';
import { isFinalPayoutError } from '../api/payments.js';
import { useDisplayCurrency } from '../hooks/useDisplayCurrency.js';
import EscrowMoneyTrail from '../components/EscrowMoneyTrail.js';
import { EmptyState, ErrorState, PageHeader, Modal, ConfirmDialog, SkeletonPage, SlideOver, Row, SectionTitle, StatusBadge } from '@funti3r/ui';
import EscrowTransactions from '../components/EscrowTransactions.js';
import EscrowReviewLog from '../components/EscrowReviewLog.js';
import RejectWorkModal from '../components/RejectWorkModal.js';
import { EXPLORER } from '@funti3r/ui';
import { useOpenParam } from '../hooks/useOpenParam.js';

interface WorkerOption { id: string; email: string }
/** Employers enter milestone amounts in USD; the XLM that gets locked is derived from the live price. */
interface MilestoneRow { description: string; amountUsd: string }

const ESCROW_BADGE: Record<Escrow['status'], ['completed' | 'failed' | 'pending', string]> = {
  active: ['completed', 'Active'],
  completed: ['completed', 'Completed'],
  refunded: ['pending', 'Refunded'],
};

const MILESTONE_BADGE: Record<string, ['completed' | 'failed' | 'pending', string]> = {
  pending: ['pending', 'Pending'],
  approved: ['pending', 'Approved — awaiting claim'],
  claimed: ['completed', 'Claimed'],
  refunded: ['failed', 'Refunded'],
};

/** One badge per milestone, folding in the worker's review state while it is still pending. */
function milestoneBadge(m: Escrow['milestones'][number]): ['completed' | 'failed' | 'pending', string] {
  if (m.status === 'pending') {
    if (m.reviewStatus === 'submitted') return ['pending', 'Work submitted'];
    if (m.reviewStatus === 'rejected') return ['failed', 'Sent back to worker'];
  }
  return MILESTONE_BADGE[m.status];
}

const txLink = (hash: string): string => `${EXPLORER}/tx/${hash}`;

function EscrowDetailDrawer({
  escrow, acting, onApprove, onReject, onRefund, onClose,
}: {
  escrow: Escrow | null;
  acting: boolean;
  onApprove: (escrow: Escrow, idx: number) => void;
  onReject: (escrow: Escrow, idx: number) => void;
  onRefund: (escrow: Escrow) => void;
  onClose: () => void;
}): JSX.Element | null {
  const dc = useDisplayCurrency();
  // Keep the last non-null escrow so content stays put during SlideOver's
  // slide-out animation (same pattern as ScheduleDetailModal).
  const [current, setCurrent] = useState<Escrow | null>(null);
  useEffect(() => {
    if (escrow) setCurrent(escrow);
  }, [escrow]);
  if (!current) return null;

  const expired = new Date(current.expiresAt) < new Date();
  const hasPending = current.milestones.some((m) => m.status === 'pending');

  return (
    <SlideOver openKey={escrow} title="Escrow Details" width={820} onClose={onClose}>
      <div style={{ marginTop: '1rem' }}>
        {/* Headline (same shape as the payment detail drawer) */}
        <div style={{
          background: '#f8fafc', border: '1px solid #e5e7eb', borderRadius: '12px',
          padding: '16px', marginBottom: '8px', textAlign: 'center',
        }}>
          <div style={{ fontSize: '1.9rem', fontWeight: 800 }}>
            {dc.format(current.total, current.tokenCode)}
          </div>
          <div style={{ color: '#6b7280', fontSize: '0.85rem', marginTop: '2px' }}>{current.workerEmail}</div>
          <StatusBadge variant={ESCROW_BADGE[current.status][0]} style={{ marginTop: '10px', display: 'inline-block' }}>
            {ESCROW_BADGE[current.status][1]}
          </StatusBadge>
          {current.frozen && (
            <StatusBadge variant="failed" style={{ marginTop: '10px', marginLeft: '8px', display: 'inline-block' }}>
              On compliance hold
            </StatusBadge>
          )}
        </div>

        <SectionTitle>Escrow</SectionTitle>
        <Row label="Expires">{new Date(current.expiresAt).toLocaleDateString()}</Row>
        <Row label="On-chain ID">#{current.onchainEscrowId}</Row>
        {current.createTxHash && (
          <Row label="Funding tx">
            <a href={txLink(current.createTxHash)} target="_blank" rel="noopener noreferrer"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              View on Explorer <HiOutlineArrowTopRightOnSquare size={13} />
            </a>
          </Row>
        )}

        <SectionTitle>Milestones</SectionTitle>
        <div className="table-responsive">
          <table className="data-table" style={{ whiteSpace: 'nowrap' }}>
            <thead>
              <tr><th>Milestone</th><th>Amount</th><th>Status</th><th></th></tr>
            </thead>
            <tbody>
              {current.milestones.map((m) => {
                const [variant, label] = milestoneBadge(m);
                return (
                  <tr key={m.idx}>
                    <td data-label="Milestone" style={{ fontWeight: 600 }}>{m.description || `Milestone ${m.idx + 1}`}</td>
                    <td data-label="Amount">{dc.format(m.amount, current.tokenCode)}</td>
                    <td data-label="Status"><StatusBadge variant={variant}>{label}</StatusBadge></td>
                    <td data-label="" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {m.status === 'pending' && current.status === 'active' && (
                        <span style={{ display: 'inline-flex', gap: 8 }}>
                          {m.reviewStatus === 'submitted' && (
                            <button
                              className="btn-secondary"
                              style={{ fontSize: '0.8rem', padding: '0.25rem 0.75rem', color: 'var(--danger)', borderColor: '#fecaca' }}
                              disabled={acting}
                              onClick={() => onReject(current, m.idx)}
                            >
                              Request changes
                            </button>
                          )}
                          <button
                            className={m.reviewStatus === 'submitted' ? 'btn-primary' : 'btn-secondary'}
                            style={{ fontSize: '0.8rem', padding: '0.25rem 0.75rem' }}
                            disabled={acting || current.frozen}
                            title={current.frozen ? 'On compliance hold' : undefined}
                            onClick={() => onApprove(current, m.idx)}
                          >
                            Approve
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <SectionTitle>Where the money went</SectionTitle>
        <EscrowMoneyTrail escrow={current} viewer="employer" />

        <SectionTitle>Review activity</SectionTitle>
        <EscrowReviewLog escrow={current} />

        <SectionTitle>Transactions</SectionTitle>
        <EscrowTransactions escrow={current} />

        {current.status === 'active' && hasPending && (
          <button
            className="btn-secondary"
            style={{ marginTop: '16px', width: '100%', color: 'var(--danger)', borderColor: '#fecaca' }}
            disabled={!expired || acting || current.frozen}
            title={current.frozen ? 'On compliance hold' : expired ? 'Reclaim all unapproved funds' : 'Available after the expiry date'}
            onClick={() => onRefund(current)}
          >
            {expired ? 'Refund unapproved funds' : 'Refund unlocks after expiry'}
          </button>
        )}
      </div>
    </SlideOver>
  );
}

export default function Escrows(): JSX.Element {
  const dc = useDisplayCurrency();
  const [escrows, setEscrows] = useState<Escrow[]>([]);
  const [loading, setLoading] = useState(true);
  const [workers, setWorkers] = useState<WorkerOption[]>([]);

  // Create form
  const [formOpen, setFormOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** The escrow last sent and the form it came from; reused only for a retry of that same form. */
  const pendingCreateRef = useRef<{ formKey: string; payload: CreateEscrowPayload } | null>(null);
  const [workerId, setWorkerId] = useState('');
  const [rows, setRows] = useState<MilestoneRow[]>([{ description: '', amountUsd: '' }]);
  const [expiresAt, setExpiresAt] = useState('');

  // Detail + confirms
  const [openId, setOpenId] = useOpenParam();
  const selected = escrows.find((e) => e.id === openId) ?? null;
  const [pendingApprove, setPendingApprove] = useState<{ escrow: Escrow; idx: number } | null>(null);
  const [pendingRefund, setPendingRefund] = useState<Escrow | null>(null);
  const [pendingReject, setPendingReject] = useState<{ escrow: Escrow; idx: number } | null>(null);
  const [acting, setActing] = useState(false);
  const [failure, setFailure] = useState<{ message: string; kind: ApiErrorKind } | null>(null);

  function load(): void {
    setFailure(null);
    listEscrows()
      .then((list) => {
        setEscrows(list);
        // Keep the open detail modal in sync after an action.
      })
      .catch((err) => setFailure({ message: apiErrorMessage(err, 'Failed to load your escrows'), kind: apiErrorKind(err) }))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
    api.get<{ users?: WorkerOption[]; data?: WorkerOption[] }>('/users?role=worker&limit=50')
      .then((res) => setWorkers(res.data.users ?? res.data.data ?? []))
      .catch((err) => toast.error(apiErrorMessage(err, 'Failed to load your workers')));
  }, []);

  // Escrows lock USDC, so the dollars the employer types are exactly what is locked: no exchange rate involved.
  const totalUsd = rows.reduce((s, r) => s + (Number(r.amountUsd) || 0), 0);

  function updateRow(i: number, patch: Partial<MilestoneRow>): void {
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  function closeForm(): void {
    setFormOpen(false);
    setWorkerId('');
    setRows([{ description: '', amountUsd: '' }]);
    setExpiresAt('');
  }

  async function handleCreate(e: FormEvent): Promise<void> {
    e.preventDefault();
    setSubmitting(true);
    // A retry of the same form resends the exact payload it first sent, with the same key, so the server replays it
    // instead of locking the money twice. Changing the form starts a new escrow, with a new key.
    const formKey = JSON.stringify({ workerId, rows, expiresAt });
    const pending = pendingCreateRef.current?.formKey === formKey ? pendingCreateRef.current : {
      formKey,
      payload: {
        workerId,
        // In USDC: the dollar amount as typed (the server checks it is positive with at most 7 decimals).
        milestones: rows.map((r) => ({ description: r.description || undefined, amount: r.amountUsd.trim() })),
        expiresAt: new Date(`${expiresAt}T23:59:59`).toISOString(),
        idempotencyKey: crypto.randomUUID(),
      },
    };
    pendingCreateRef.current = pending;
    try {
      const result = await createEscrow(pending.payload);
      if (result.status === 'submitted') {
        toast.info('Escrow sent — waiting for the Stellar network to confirm it. It appears here once confirmed.');
      } else {
        toast.success(`Escrow funded on-chain (${result.txHash.slice(0, 8)}…)`);
      }
      pendingCreateRef.current = null;
      closeForm();
      load();
    } catch (err) {
      // A definite refusal means nothing was locked: the next try is a new escrow. Otherwise keep the key for a retry.
      if (isFinalPayoutError(err)) pendingCreateRef.current = null;
      toast.error(apiErrorMessage(err, 'Failed to create escrow'));
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmApprove(): Promise<void> {
    if (!pendingApprove) return;
    setActing(true);
    try {
      await approveMilestone(pendingApprove.escrow.id, pendingApprove.idx);
      toast.success('Milestone approved — the worker can now claim it');
      load();
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to approve milestone'));
    } finally {
      setActing(false);
      setPendingApprove(null);
    }
  }

  async function confirmRefund(): Promise<void> {
    if (!pendingRefund) return;
    setActing(true);
    try {
      const { refunded, tokenCode } = await refundEscrow(pendingRefund.id);
      toast.success(`${dc.format(refunded, tokenCode)} refunded to your wallet`);
      load();
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Failed to refund escrow'));
    } finally {
      setActing(false);
      setPendingRefund(null);
    }
  }

  const claimedCount = (e: Escrow): number => e.milestones.filter((m) => m.status === 'claimed').length;
  const isExpired = (e: Escrow): boolean => new Date(e.expiresAt) < new Date();

  if (loading) return <SkeletonPage />;
  // Only a first load that failed replaces the page; a failed refresh after an action keeps what is on screen.
  if (failure && escrows.length === 0) {
    return <ErrorState message={failure.message} kind={failure.kind} onRetry={() => { setLoading(true); load(); }} />;
  }

  return (
    <div className="dashboard">
      <Helmet>
        <title>Escrows | Funti3rPay</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      <PageHeader
        title="Escrows"
        subtitle="Lock funds on-chain, release them per approved milestone"
        actions={
          <button className="btn-cta" onClick={() => setFormOpen(true)}>
            New Escrow
          </button>
        }
      />

      {escrows.length === 0 ? (
        <section className="section">
          <EmptyState
            icon={HiOutlineLockClosed}
            title="No escrows yet"
            message="An escrow locks money for a worker's milestones, and releases each one when you approve their work."
            action={<button className="btn-primary" onClick={() => setFormOpen(true)}>Create your first escrow</button>}
          />
        </section>
      ) : (
        <section className="section">
          <div className="table-responsive">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Worker</th>
                  <th>Total</th>
                  <th>Milestones</th>
                  <th>Status</th>
                  <th>Expires</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {escrows.map((e) => (
                  <tr key={e.id} onClick={() => setOpenId(e.id)} style={{ cursor: 'pointer' }}>
                    <td data-label="Worker">{e.workerEmail}</td>
                    <td data-label="Total">{dc.format(e.total, e.tokenCode)}</td>
                    <td data-label="Milestones">{claimedCount(e)}/{e.milestones.length} claimed</td>
                    <td data-label="Status">
                      <StatusBadge variant={ESCROW_BADGE[e.status][0]}>{ESCROW_BADGE[e.status][1]}</StatusBadge>
                    </td>
                    <td data-label="Expires">
                      {isExpired(e) && e.status === 'active'
                        ? <StatusBadge variant="failed">Expired</StatusBadge>
                        : new Date(e.expiresAt).toLocaleDateString()}
                    </td>
                    <td>
                      {e.createTxHash && (
                        <a href={txLink(e.createTxHash)} target="_blank" rel="noopener noreferrer" title="Funding transaction" onClick={(ev) => ev.stopPropagation()}>
                          <HiOutlineArrowTopRightOnSquare size={14} />
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Create modal */}
      <Modal open={formOpen} onClose={closeForm} title="New Escrow" closeButton maxWidth="540px">
        <form onSubmit={handleCreate} className="payment-form">
          <p style={{ fontSize: '0.8rem', color: '#6b7280', marginTop: 0 }}>
            The total is locked in the escrow smart contract immediately. You approve milestones as
            work completes; the worker claims each approved amount. Unapproved funds return to you
            after the expiry date.
          </p>
          <label>Worker
            <select value={workerId} onChange={(e) => setWorkerId(e.target.value)} required>
              <option value="">Select a worker…</option>
              {workers.map((w) => (
                <option key={w.id} value={w.id}>{w.email}</option>
              ))}
            </select>
          </label>

          <div style={{ fontSize: '0.78rem', fontWeight: 600, color: '#6b7280', marginTop: '4px' }}>
            Milestones (amounts in {dc.code})
          </div>
          {rows.map((row, i) => (
            <div key={i} style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <input
                style={{ flex: 2, minWidth: 0 }}
                placeholder={`Milestone ${i + 1} — e.g. Design complete`}
                value={row.description}
                onChange={(e) => updateRow(i, { description: e.target.value })}
              />
              <input
                type="number" min="0.01" step="0.01" placeholder={dc.code} required
                style={{ width: '110px' }}
                value={row.amountUsd}
                onChange={(e) => updateRow(i, { amountUsd: e.target.value })}
              />
              <button
                type="button"
                disabled={rows.length <= 1}
                onClick={() => setRows((r) => r.filter((_, idx) => idx !== i))}
                style={{ width: '32px', height: '32px', flexShrink: 0, border: '1px solid #e5e7eb', borderRadius: '6px', background: '#fff', color: '#ef4444', cursor: rows.length > 1 ? 'pointer' : 'not-allowed', opacity: rows.length > 1 ? 1 : 0.4 }}
              >
                ✕
              </button>
            </div>
          ))}
          <button type="button" className="btn-secondary" style={{ alignSelf: 'flex-start' }}
            onClick={() => setRows((r) => [...r, { description: '', amountUsd: '' }])}>
            + Add milestone
          </button>

          <label>Expiry date
            <input
              type="date" required
              min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
          </label>

          {totalUsd > 0 && (
            <p style={{ margin: '-4px 0 4px', fontSize: '0.85rem', color: '#065f46', fontWeight: 600 }}>
              Total locked: {dc.format(totalUsd, 'USDC')}
            </p>
          )}

          <div className="form-actions">
            <button type="button" className="btn-secondary" onClick={closeForm}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={submitting || !workerId}>
              {submitting ? 'Funding on-chain…' : `Fund ${totalUsd > 0 ? dc.formatValue(totalUsd) : 'escrow'}`}
            </button>
          </div>
        </form>
      </Modal>

      {/* Detail drawer */}
      <EscrowDetailDrawer
        escrow={selected}
        acting={acting}
        onApprove={(escrow, idx) => setPendingApprove({ escrow, idx })}
        onReject={(escrow, idx) => setPendingReject({ escrow, idx })}
        onRefund={(escrow) => setPendingRefund(escrow)}
        onClose={() => setOpenId(null)}
      />

      <RejectWorkModal
        target={pendingReject && {
          escrowId: pendingReject.escrow.id,
          idx: pendingReject.idx,
          title: pendingReject.escrow.milestones[pendingReject.idx]?.description || `Milestone ${pendingReject.idx + 1}`,
        }}
        onClose={() => setPendingReject(null)}
        onDone={load}
      />

      <ConfirmDialog
        open={!!pendingApprove}
        title="Approve milestone"
        message={`Approve milestone ${pendingApprove ? pendingApprove.idx + 1 : ''} (${pendingApprove ? dc.format(pendingApprove.escrow.milestones[pendingApprove.idx]?.amount ?? 0, pendingApprove.escrow.tokenCode) : ''})? This is recorded on-chain and cannot be undone — the worker gains the right to claim these funds.`}
        confirmLabel={acting ? 'Approving…' : 'Approve'}
        onConfirm={confirmApprove}
        onCancel={() => setPendingApprove(null)}
      />

      <ConfirmDialog
        open={!!pendingRefund}
        title="Refund unapproved funds"
        message="All still-pending milestone funds return to your wallet. Milestones you already approved stay claimable by the worker. This cannot be undone."
        confirmLabel={acting ? 'Refunding…' : 'Refund'}
        danger
        onConfirm={confirmRefund}
        onCancel={() => setPendingRefund(null)}
      />
    </div>
  );
}
