import { useEffect, useState } from 'react';
import { useAuthStore, api, apiErrorMessage, apiErrorStatus, shownKyc } from '@funti3r/web-core';
import { StatusBadge } from '@funti3r/ui';

interface KYCStatusData {
  id?: string;
  status: 'pending' | 'verified' | 'rejected';
  verified_at?: string;
  rejection_reason?: string;
  submitted_at?: string | null;
  updated_at?: string;
  basis?: string;
}

const BADGES: Record<string, ['completed' | 'failed' | 'pending', string]> = {
  verified: ['completed', 'KYC verified'],
  rejected: ['failed', 'KYC rejected'],
  pending: ['pending', 'KYC pending review'],
};

export function KYCStatus({ onStatusChange }: { onStatusChange?: (status: KYCStatusData['status'] | null) => void }): JSX.Element {
  const { user } = useAuthStore();
  const [status, setStatus] = useState<KYCStatusData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Poll quickly only while a review is in flight; otherwise just notice a resubmission now and then. Never poll
  // from a background tab.
  const pollMs = status?.status === 'pending' ? 5_000 : 30_000;

  useEffect(() => {
    if (!user?.userId) {
      setLoading(false);
      return;
    }

    fetchKYCStatus();
    const interval = setInterval(() => {
      if (!document.hidden) fetchKYCStatus();
    }, pollMs);
    return () => clearInterval(interval);
  }, [user?.userId, pollMs]);

  const fetchKYCStatus = async (): Promise<void> => {
    try {
      if (!user?.userId) return;

      const { data } = await api.get<KYCStatusData>(`/compliance/${user.userId}/status`);
      // An account that never submitted reads as no submission, whatever testnet auto-approve answers.
      const submitted = shownKyc<{ status: string; basis?: string }>(data).status === 'none' ? null : data;
      setStatus(submitted);
      onStatusChange?.(submitted?.status ?? null);
      setError('');
    } catch (err) {
      // 404 simply means no submission yet (when auto-approve is off).
      if (apiErrorStatus(err) === 404) {
        setStatus(null);
        onStatusChange?.(null);
      } else {
        console.error('Failed to fetch KYC status:', err);
        setError(apiErrorMessage(err, 'Failed to load KYC status'));
      }
    } finally {
      setLoading(false);
    }
  };

  if (loading && !status) {
    return <div style={{ color: 'var(--gray-600)', fontSize: '0.88rem' }}>Loading KYC status...</div>;
  }

  if (!status) {
    return <p style={{ color: 'var(--gray-600)', fontSize: '0.88rem', margin: 0 }}>No KYC submission found.</p>;
  }

  const [variant, label] = BADGES[status.status] ?? BADGES.pending;
  const submittedDate = status.submitted_at ? new Date(status.submitted_at).toLocaleDateString() : 'Unknown';
  const verifiedDate = status.verified_at ? new Date(status.verified_at).toLocaleDateString() : null;
  const line = { margin: '8px 0 0', fontSize: '0.88rem', color: 'var(--gray-600)' } as const;

  return (
    <div>
      <StatusBadge variant={variant}>{label}</StatusBadge>

      {status.status === 'pending' && (
        <>
          <p style={line}>Submitted {submittedDate}.</p>
          <p style={line}>Your KYC is under review. This typically takes 1-3 business days.</p>
        </>
      )}

      {status.status === 'verified' && (
        <>
          {verifiedDate && <p style={line}>Verified {verifiedDate}.</p>}
          <p style={line}>Your identity has been verified. You can now send and receive payments.</p>
        </>
      )}

      {status.status === 'rejected' && (
        <>
          {status.rejection_reason && <div className="error-banner" style={{ margin: '12px 0 0' }}>{status.rejection_reason}</div>}
          <p style={line}>Please review the reason above and resubmit with correct information.</p>
        </>
      )}

      {error && <div className="error-banner" style={{ margin: '12px 0 0' }}>{error}</div>}
    </div>
  );
}
