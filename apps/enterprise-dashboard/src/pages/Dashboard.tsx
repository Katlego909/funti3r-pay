import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import {
  HiOutlineUsers,
  HiOutlineBanknotes,
  HiOutlineClock,
  HiOutlineCheckCircle,
  HiOutlineArrowTopRightOnSquare,
  HiOutlineLockClosed,
} from 'react-icons/hi2';
import { exportAnalyticsCSV, exportAnalyticsPDF } from '../utils/export/analytics.js';
import { formatCompanyLabel } from '../utils/export/format.js';
import { EmptyState, ErrorState, ExportButtons, MetricCard, SkeletonPage, StatusBadge, statusClass } from '@funti3r/ui';
import {
  getSummary,
  getRecentPayments,
  listPayments,
  type Payment,
  type PaymentSummary,
} from '../api/payments.js';
import { getUserSummary } from '../api/workers.js';
import { balanceUnknown, type WalletResponse } from '../api/wallets.js';
import { getEscrowSummary, type EscrowSummary } from '../api/escrows.js';
import { useDisplayCurrency } from '../hooks/useDisplayCurrency.js';
import { api, apiErrorKind, apiErrorMessage, useAuthStore, type ApiErrorKind } from '@funti3r/web-core';
import InsightsCharts, { RAIL_LABELS } from '../components/InsightsCharts.js';
import PaymentDetailModal from '../components/PaymentDetailModal.js';
import { EXPLORER } from '@funti3r/ui';

export default function Dashboard(): JSX.Element {
  const user = useAuthStore((s) => s.user);
  const isEnterprise = user?.role !== 'worker';
  // One currency for this viewer: a worker's preferred currency, USD for employers.
  const dc = useDisplayCurrency();
  /**
   * One escrow figure across tokens (USDC, XLM for older escrows): each is converted to the display currency before
   * adding, never summed as raw amounts. '—' when a rate is missing rather than a figure that leaves part out.
   */
  const formatEscrowTotal = (summary: EscrowSummary, field: 'locked' | 'claimed'): string => {
    let sum = 0;
    for (const t of summary.totals) {
      const v = dc.convert(t[field], t.tokenCode);
      if (v === null) return '—';
      sum += v;
    }
    return dc.formatValue(sum);
  };

  const [summary, setSummary] = useState<PaymentSummary | null>(null);
  const [userCount, setUserCount] = useState<number | null>(null);
  const [companyName, setCompanyName] = useState<string | null>(null);
  const [walletBalance, setWalletBalance] = useState<string | null>(null);
  const [balanceFailed, setBalanceFailed] = useState(false);
  const [otherBalances, setOtherBalances] = useState<Array<{ code: string; balance: string }>>([]);
  const [escrow, setEscrow] = useState<EscrowSummary | null>(null);
  const [recent, setRecent] = useState<Payment[]>([]);
  const [chartPayments, setChartPayments] = useState<Payment[]>([]);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ message: string; kind: ApiErrorKind } | null>(null);
  // Bumped by "Try again": the load below runs again.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!user?.userId) return;
    setLoading(true);
    setFailure(null);

    async function fetchWalletBalance(): Promise<void> {
      try {
        const { data } = await api.get<WalletResponse>(isEnterprise ? '/wallets/company' : `/wallets/${user!.userId}`);
        if (balanceUnknown(data)) {
          setWalletBalance(null);
          setBalanceFailed(true);
          return;
        }
        setBalanceFailed(false);
        const all = data.balances ?? [];
        const xlmBalance = all.find((b) => b.asset_type === 'native')?.balance;
        const others = all
          .filter((b) => b.asset_code && Number(b.balance) > 0)
          .map((b) => ({ code: b.asset_code as string, balance: b.balance as string }));
        setWalletBalance(xlmBalance ?? '0');
        setOtherBalances(others);
      } catch {
        setWalletBalance(null);
        setBalanceFailed(true);
      }
    }

    const summaryFetch = isEnterprise
      ? Promise.all([getSummary(), getUserSummary(), getRecentPayments(8)]).then(
          ([pSummary, uSummary, payments]) => {
            setSummary(pSummary);
            setUserCount(uSummary.total);
            setRecent(payments);
          }
        )
      : Promise.all([getSummary(), getRecentPayments(8)]).then(([pSummary, payments]) => {
          setSummary(pSummary);
          setRecent(payments);
        });

    summaryFetch
      .catch((err) => setFailure({ message: apiErrorMessage(err, 'Failed to load the dashboard'), kind: apiErrorKind(err) }))
      .finally(() => setLoading(false));

    fetchWalletBalance();
    getEscrowSummary().then(setEscrow).catch(() => setEscrow(null));

    if (isEnterprise) {
      api.get<{ company_name?: string }>(`/users/${user.userId}`)
        .then((r) => setCompanyName(r.data.company_name ?? null))
        .catch(() => setCompanyName(null));
    }

    const chartQuery = isEnterprise
      ? listPayments({ limit: 200 })
      : listPayments({ workerId: user.userId, limit: 200 });

    chartQuery.then(({ payments }) => setChartPayments(payments)).catch(() => setChartPayments([]));
  }, [user, isEnterprise, attempt]);

  if (loading) return <SkeletonPage />;
  if (failure) return <ErrorState message={failure.message} kind={failure.kind} onRetry={() => setAttempt((n) => n + 1)} />;

  const pending = summary?.byStatus['pending'] ?? 0;
  const processing = summary?.byStatus['processing'] ?? 0;

  const balanceXlm = walletBalance ? parseFloat(walletBalance) : 0;
  const unit = (lbl: string): JSX.Element => (
    <span style={{ fontSize: '0.5em', fontWeight: 600, marginLeft: '0.2em', opacity: 0.85 }}>
      {lbl}
    </span>
  );
  // The whole wallet as one figure. If any asset can't be priced, say so instead of under-counting.
  const walletParts = [
    dc.convert(balanceXlm, 'XLM'),
    ...otherBalances.map((b) => dc.convert(parseFloat(b.balance), b.code)),
  ];
  const walletTotal = walletParts.every((v) => v !== null)
    ? (walletParts as number[]).reduce((sum, v) => sum + v, 0)
    : null;

  return (
    <div className="dashboard">
      <Helmet>
        <title>Dashboard | Funti3rPay</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      {/* Header */}
      <div className="dashboard-header">
        <div className="dashboard-greeting">
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <h2 className="greeting-name">Hello, {user?.email.split('@')[0]}</h2>
            {isEnterprise && companyName && (
              <span style={{
                fontSize: '12px', fontWeight: 700, color: 'var(--primary)',
                background: 'rgba(66, 10, 99, 0.08)', padding: '3px 10px',
                borderRadius: '999px', whiteSpace: 'nowrap',
              }}>
                {companyName}
              </span>
            )}
          </div>
          <p className="greeting-sub">
            {isEnterprise ? 'Overview of your payment operations' : 'Your incoming payments'}
          </p>
        </div>
        {isEnterprise ? (
          // No alignItems — children stretch to the tallest button (same as Payments)
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {summary && recent.length > 0 && (
              <ExportButtons onCSV={() => exportAnalyticsCSV(summary, recent)} onPDF={() => exportAnalyticsPDF(summary, recent)} />
            )}
            <Link to="/payments" className="btn-cta">
              New Payout
            </Link>
          </div>
        ) : (
          <Link to="/wallet" className="btn-cta">
            My Wallet
          </Link>
        )}
      </div>

      {/* Metric cards */}
      <div className="metrics-grid">
        <MetricCard
          icon={HiOutlineBanknotes} accent="orange" label="Wallet Balance"
          value={walletBalance && walletTotal !== null ? dc.formatValue(walletTotal) : undefined}
          note={balanceFailed ? 'Could not read your balance just now' : walletBalance ? 'Current on-chain balance' : undefined}
        />
        <MetricCard
          icon={HiOutlineBanknotes} accent="green" label={isEnterprise ? 'Total Payments' : 'Total Received'}
          value={summary ? dc.format(summary.completedVolumeUsd, 'USD') : undefined}
          note={summary ? `Lifetime total ${isEnterprise ? 'sent' : 'received'} · ${summary.byStatus['completed'] ?? 0} transactions` : undefined}
        />
        {/* Escrow: money locked in the contract and what has been released */}
        <MetricCard
          icon={HiOutlineLockClosed} accent="blue" label={isEnterprise ? 'Locked in Escrow' : 'In Escrow for You'}
          value={escrow ? formatEscrowTotal(escrow, 'locked') : undefined}
          note={escrow ? `${formatEscrowTotal(escrow, 'claimed')} released ${isEnterprise ? 'to workers' : 'to your wallet'}` : undefined}
        />
        {isEnterprise ? (
          <MetricCard
            icon={HiOutlineUsers} accent="purple" label="Total Workers"
            value={userCount ?? undefined} note={userCount !== null ? 'registered workers' : undefined}
          />
        ) : (
          <MetricCard
            icon={HiOutlineClock} accent="warning" label="Pending"
            value={pending + processing} note={pending + processing > 0 ? 'awaiting settlement' : undefined}
          />
        )}
        {isEnterprise ? (
          <MetricCard
            icon={HiOutlineCheckCircle} accent="warning" label="Success Rate"
            value={summary ? <>{summary.successRate}{unit('%')}</> : undefined}
          />
        ) : (
          <MetricCard
            icon={HiOutlineCheckCircle} accent="purple" label="Completed"
            value={summary?.byStatus['completed']} note="payments received"
          />
        )}
      </div>

      {/* Charts */}
      <InsightsCharts
        payments={chartPayments}
        dc={dc}
        byStatus={summary?.byStatus ?? {}}
        isWorker={!isEnterprise}
      />

      {/* Recent transactions + breakdown */}
      <div className="content-grid">
        <section className="section">
          <h3>Recent Transactions</h3>
          {recent.length === 0 ? (
            <EmptyState
              title={isEnterprise ? 'No payments yet' : 'No payments received yet'}
              message={isEnterprise ? 'Pay a worker and the payment shows up here as soon as it is sent.' : 'When an employer pays you, it shows up here.'}
              action={isEnterprise ? <Link to="/payments" className="btn-cta">New payout</Link> : undefined}
            />
          ) : (
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>{isEnterprise ? 'Worker' : 'From'}</th>
                    <th>Amount</th>
                    <th>Rail</th>
                    <th>Status</th>
                    <th>Date</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {recent.map((p) => (
                    <tr key={p.id} onClick={() => setDetailId(p.id)} style={{ cursor: 'pointer' }}>
                      <td data-label="ID">#{p.id.slice(0, 8)}</td>
                      <td data-label={isEnterprise ? 'Worker' : 'From'}>
                        {isEnterprise
                          ? p.worker_email ?? p.worker_id.slice(0, 8)
                          : formatCompanyLabel(p.company_name, p.enterprise_email ?? p.enterprise_id.slice(0, 8))}
                      </td>
                      <td data-label="Amount">{dc.format(p.amount, p.currency)}</td>
                      <td data-label="Rail" style={{ whiteSpace: 'nowrap' }}>{RAIL_LABELS[p.rail ?? 'stellar'] ?? p.rail}</td>
                      <td data-label="Status">
                        <StatusBadge status={p.status} />
                      </td>
                      <td data-label="Date">{new Date(p.created_at).toLocaleDateString()}</td>
                      <td>
                        {p.stellar_tx_hash && (
                          <a
                            href={`${EXPLORER}/tx/${p.stellar_tx_hash}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="View on Stellar Explorer"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <HiOutlineArrowTopRightOnSquare size={14} />
                          </a>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="section">
          <h3>Payment Breakdown</h3>
          {summary && Object.keys(summary.byStatus).length === 0 && <EmptyState compact title="Nothing to break down yet" />}
          {summary && Object.keys(summary.byStatus).length > 0 && (
            <div className="status-list">
              {Object.entries(summary.byStatus).map(([status, count]) => (
                <div className="status-item" key={status}>
                  <div className={`status-dot ${statusClass(status)}`} />
                  <div>
                    <div className="status-name" style={{ textTransform: 'capitalize' }}>
                      {status}
                    </div>
                    <div className="status-detail">
                      {count} transaction{count !== 1 ? 's' : ''}
                    </div>
                  </div>
                  <div className="status-badge">{count}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <PaymentDetailModal paymentId={detailId} onClose={() => setDetailId(null)} />
    </div>
  );
}
