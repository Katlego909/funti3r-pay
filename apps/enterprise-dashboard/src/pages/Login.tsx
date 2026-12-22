import { useState, FormEvent } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { toast } from 'sonner';
import { loginPasskey, devLogin, useAuthStore, apiErrorMessage } from '@funti3r/web-core';

// No passkey for this email here, the wrong passkey and a dismissed prompt all get the same message: the server
// deliberately doesn't say which, as that would tell anyone whether an email has an account.
function loginErrorMessage(err: unknown): string {
  const apiError = apiErrorMessage(err, '');
  if (apiError && !/verification failed/i.test(apiError)) return apiError;
  return "Couldn't sign in with a passkey on this device. Check the email, or use “Get a sign-in link” if this is a new device.";
}

export default function Login(): JSX.Element {
  const navigate = useNavigate();
  // Set by RedirectToLogin when a signed-out visitor opened an app page; send them back there after sign-in.
  const from = (useLocation().state as { from?: { pathname?: string; search?: string } } | null)?.from;
  const returnTo = from?.pathname ? `${from.pathname}${from.search ?? ''}` : '/';
  const setSession = useAuthStore((s) => s.setSession);
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setLoading(true);
    try {
      const session = await loginPasskey(email);
      setSession({ userId: session.userId, email: session.email, role: session.role, companyId: session.companyId ?? undefined }, session.accessToken);
      navigate(returnTo);
    } catch (err: unknown) {
      toast.error(loginErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleDevLogin(): Promise<void> {
    setLoading(true);
    try {
      await devLogin(email);
      navigate(returnTo);
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Dev login failed'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-page">
      <Helmet>
        <title>Sign In | Funti3rPay</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      <div className="auth-card">
        <img src="/images/logo.png" alt="Funti3rPay" className="auth-logo" />

        <h2>Welcome back</h2>
        <p className="auth-subtitle">Enter your email and authenticate with your passkey to continue.</p>

        <form onSubmit={handleSubmit} className="auth-form">
          <label>
            Email
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              required
              autoComplete="email"
            />
          </label>

          <button type="submit" className="btn-cta" disabled={loading || !email}>
            {loading ? 'Authenticating…' : 'Sign in with Passkey'}
          </button>

          <div className="auth-divider">dev only</div>

          <button
            type="button"
            className="auth-dev-btn"
            onClick={handleDevLogin}
            disabled={loading || !email}
          >
            Sign in without passkey
          </button>
        </form>

        <p className="auth-link">
          Don't have an account? <Link to="/register">Register</Link>
        </p>
        <p className="auth-link" style={{ marginTop: '8px' }}>
          New device? <Link to="/recovery/start">Get a sign-in link</Link>
        </p>
      </div>
    </div>
  );
}
