import { Link } from 'react-router-dom';
import { HiOutlineCheckCircle, HiOutlineExclamationCircle } from 'react-icons/hi2';
import { api, apiErrorStatus, shownKyc, useLoad } from '@funti3r/web-core';

/** What the badge says for each KYC record state; 'none' is an account that never submitted. */
const STATES: Record<string, { text: string; color: string; action?: string }> = {
  verified: { text: 'Verified account', color: '#059669' },
  pending: { text: 'Verification pending review', color: '#b45309', action: 'View' },
  rejected: { text: 'Verification rejected', color: '#dc2626', action: 'Resubmit' },
  none: { text: 'Not verified', color: '#6b7280', action: 'Verify your identity' },
};

async function kycState(userId: string): Promise<string> {
  try {
    const { data } = await api.get<{ status: string; basis?: string }>(`/compliance/${userId}/status`);
    return shownKyc(data).status;
  } catch (err) {
    if (apiErrorStatus(err) === 404) return 'none';
    throw err;
  }
}

/** The account's real identity-check state. Says nothing while loading or when it cannot be read. */
export default function VerificationBadge({ userId }: { userId: string }): JSX.Element | null {
  const { data } = useLoad(() => kycState(userId), [userId]);
  if (!data) return null;
  const state = STATES[data] ?? STATES.pending!;
  const Icon = data === 'verified' ? HiOutlineCheckCircle : HiOutlineExclamationCircle;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <Icon size={18} style={{ color: state.color }} />
      <span style={{ fontSize: 14, fontWeight: 500, color: state.color }}>{state.text}</span>
      {state.action && <Link to="/kyc" style={{ fontSize: 13, fontWeight: 600 }}>{state.action}</Link>}
    </div>
  );
}
