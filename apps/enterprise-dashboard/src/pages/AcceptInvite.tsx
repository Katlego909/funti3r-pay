import { api, apiErrorMessage, logout, useAuthStore, useLoad } from '@funti3r/web-core';
import { useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

/**
 * A worker-invite link opened by someone already signed in. A new worker accepts theirs by registering; this is for
 * an account that exists. The server decides who may accept: only the worker the invite was sent to.
 */
export default function AcceptInvite(): JSX.Element {
  const token = useSearchParams()[0].get('invite');
  if (!token) return <Navigate to="/" replace />;
  return <Invite token={token} />;
}

function Invite({ token }: { token: string }): JSX.Element {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useAuthStore((s) => s.user);
  const clearSession = useAuthStore((s) => s.clearSession);
  const [busy, setBusy] = useState(false);
  const invite = useLoad(
    async () => (await api.get<{ email: string; companyName?: string | null }>(`/invites/${token}`)).data,
    [token],
  );

  async function accept(): Promise<void> {
    setBusy(true);
    try {
      await api.post(`/invites/${token}/accept`);
      toast.success('You joined the team');
      navigate('/', { replace: true });
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not accept the invite'));
      setBusy(false);
    }
  }

  async function switchAccount(): Promise<void> {
    await logout();
    clearSession();
    navigate('/login', { state: { from: location } });
  }

  const forMe = !!invite.data && user?.role === 'worker' && user.email.toLowerCase() === invite.data.email.toLowerCase();
  const company = invite.data?.companyName || 'a company';

  return (
    <div className="auth-page">
      <Helmet>
        <title>Team invite | Funti3rPay</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      <div className="auth-card">
        <img src="/images/logo.png" alt="Funti3rPay" className="auth-logo" />
        <h2>Team invite</h2>
        {invite.loading && <p className="auth-subtitle">Checking your invite…</p>}
        {invite.error && <p className="auth-error">This invite link has expired or was already used. Ask your employer for a new one.</p>}
        {invite.data && forMe && (
          <>
            <p className="auth-subtitle">Join <strong>{company}</strong> as a worker so they can pay you.</p>
            <button type="button" className="btn-cta" disabled={busy} onClick={() => void accept()}>
              {busy ? 'Joining…' : 'Accept invite'}
            </button>
          </>
        )}
        {invite.data && !forMe && (
          <>
            <p className="auth-subtitle">
              This invite is for the worker account <strong>{invite.data.email}</strong>. You are signed in as {user?.email}.
            </p>
            <button type="button" className="btn-cta" onClick={() => void switchAccount()}>Sign in with that account</button>
          </>
        )}
        <p className="auth-link"><Link to="/">Back to my dashboard</Link></p>
      </div>
    </div>
  );
}
