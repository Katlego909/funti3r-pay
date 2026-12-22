import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import {
  HiOutlineChartBar,
  HiOutlineArrowPathRoundedSquare,
  HiOutlineUsers,
  HiOutlineBanknotes,
  HiOutlineShieldCheck,
  HiOutlineClock,
  HiOutlineUser,
  HiOutlineCog6Tooth,
  HiOutlineLifebuoy,
  HiOutlineBell,
  HiOutlineLockClosed,
} from 'react-icons/hi2';
import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { toast } from 'sonner';
import { useNotificationStore } from './store/notificationStore.js';
import { useAuthStore, logout } from '@funti3r/web-core';
import { AppShell, SkeletonPage } from '@funti3r/ui';
import GlobalSearch from './components/GlobalSearch.js';
import { Toaster } from 'sonner';
import ErrorBoundary from './components/ErrorBoundary.js';
// Shared styles (tables, cards, landing/legal layout) that several pages use without importing them themselves. They
// used to arrive as a side effect of importing Dashboard/Landing/HelpCenter here, so they stay global and in this
// order — before App.css, as before — now that those pages load on demand.
import '@funti3r/ui/dashboard.css';
import './styles/Landing.css';
import './styles/HelpCenter.css';
import '@funti3r/ui/app.css';

// Each page is its own chunk, so a visitor downloads only the screen they open (charts, PDF and the long legal
// pages stay out of the first load).
const Dashboard = lazy(() => import('./pages/Dashboard.js'));
const Payments = lazy(() => import('./pages/Payments.js'));
const Schedules = lazy(() => import('./pages/Schedules.js'));
const Escrows = lazy(() => import('./pages/Escrows.js'));
const Workers = lazy(() => import('./pages/Workers.js'));
const Profile = lazy(() => import('./pages/Profile.js'));
const Settings = lazy(() => import('./pages/Settings.js'));
const Support = lazy(() => import('./pages/Support.js'));
const WorkerProfile = lazy(() => import('./pages/WorkerProfile.js'));
const Wallet = lazy(() => import('./pages/Wallet.js'));
const KYC = lazy(() => import('./pages/KYC.js'));
const PaymentHistory = lazy(() => import('./pages/PaymentHistory.js'));
const Login = lazy(() => import('./pages/Login.js'));
const Register = lazy(() => import('./pages/Register.js'));
const AcceptInvite = lazy(() => import('./pages/AcceptInvite.js'));
const Landing = lazy(() => import('./pages/Landing.js'));
const Terms = lazy(() => import('./pages/Terms.js'));
const Privacy = lazy(() => import('./pages/Privacy.js'));
const Compliance = lazy(() => import('./pages/Compliance.js'));
const Proof = lazy(() => import('./pages/Proof.js'));
const HelpCenter = lazy(() => import('./pages/HelpCenter.js'));
const RecoveryStart = lazy(() => import('./pages/RecoveryStart.js'));
const RecoveryVerify = lazy(() => import('./pages/RecoveryVerify.js'));
const NotFound = lazy(() => import('./pages/NotFound.js'));

// Signed-in pages. Signed out, these send the visitor to login (and back afterwards) instead of a 404; signed in as
// the other role, they go to the dashboard.
const WORKER_ONLY_PATHS = ['/wallet', '/kyc'];
const ENTERPRISE_ONLY_PATHS = ['/schedules', '/escrows', '/workers'];
const APP_PATHS = ['/payments', '/profile', '/settings', '/support', ...WORKER_ONLY_PATHS, ...ENTERPRISE_ONLY_PATHS];

function hasToken(): boolean {
  const storeToken = useAuthStore.getState().accessToken;
  if (storeToken) return true;
  const sessionToken = sessionStorage.getItem('access_token');
  if (sessionToken) {
    console.warn('[Auth] Token in sessionStorage but not in store, syncing...');
    useAuthStore.getState().initializeFromStorage();
    return true;
  }
  return false;
}

function RedirectToLogin(): JSX.Element {
  const location = useLocation();
  return <Navigate to="/login" state={{ from: location }} replace />;
}

function ProtectedRoute({ children }: { children: React.ReactNode }): JSX.Element {
  const token = useAuthStore((s) => s.accessToken);
  if (!token) return <RedirectToLogin />;
  return <>{children}</>;
}

const ENTERPRISE_NAV = [
  { to: '/', icon: HiOutlineChartBar, label: 'Dashboard' },
  { to: '/payments', icon: HiOutlineArrowPathRoundedSquare, label: 'Payments' },
  { to: '/schedules', icon: HiOutlineClock, label: 'Schedules' },
  { to: '/escrows', icon: HiOutlineLockClosed, label: 'Escrows' },
  { to: '/workers', icon: HiOutlineUsers, label: 'Workers' },
];

const WORKER_NAV = [
  { to: '/', icon: HiOutlineChartBar, label: 'Dashboard' },
  { to: '/payments', icon: HiOutlineArrowPathRoundedSquare, label: 'Payment History' },
  { to: '/wallet', icon: HiOutlineBanknotes, label: 'Wallet' },
  { to: '/kyc', icon: HiOutlineShieldCheck, label: 'KYC' },
];

const FOOTER_LINKS = [
  { to: '/settings', icon: HiOutlineCog6Tooth, label: 'Settings' },
  { to: '/support', icon: HiOutlineLifebuoy, label: 'Support' },
];

const MENU_LINKS = [
  { to: '/profile', icon: HiOutlineUser, label: 'Profile' },
  { to: '/settings', icon: HiOutlineCog6Tooth, label: 'Settings' },
];

function formatTimeAgo(dateStr: string): string {
  const mins = Math.floor((Date.now() - new Date(dateStr).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function NotificationPanel({ onClose }: { onClose: () => void }): JSX.Element {
  const { notifications, unreadCount, loading, markRead, markAllRead } = useNotificationStore();

  return (
    <>
      <div style={{ position: 'fixed', inset: 0, zIndex: 149 }} onClick={onClose} />
      <div style={{
        position: 'absolute',
        top: 'calc(100% + 8px)',
        right: 0,
        width: '360px',
        background: '#fff',
        border: '1px solid var(--gray-200)',
        borderRadius: '16px',
        boxShadow: '0 8px 32px rgba(0,0,0,0.12)',
        zIndex: 300,
        overflow: 'hidden',
      }}>
        <div style={{
          padding: '14px 18px',
          borderBottom: '1px solid var(--gray-100)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}>
          <span style={{ fontWeight: 700, fontSize: '14px', color: 'var(--gray-900)' }}>
            Notifications
            {unreadCount > 0 && (
              <span style={{ marginLeft: '6px', color: 'var(--accent)', fontWeight: 700 }}>
                ({unreadCount})
              </span>
            )}
          </span>
          {unreadCount > 0 && (
            <button
              onClick={markAllRead}
              style={{ fontSize: '12px', color: 'var(--gray-600)', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 600, padding: 0 }}
            >
              Mark all read
            </button>
          )}
        </div>

        <div style={{ maxHeight: '420px', overflowY: 'auto' }}>
          {loading && notifications.length === 0 ? (
            <div style={{ padding: '32px', textAlign: 'center', fontSize: '13px', color: 'var(--gray-600)' }}>
              Loading…
            </div>
          ) : notifications.length === 0 ? (
            <div style={{ padding: '40px 24px', textAlign: 'center' }}>
              <HiOutlineBell size={28} style={{ color: 'var(--gray-300)', marginBottom: '8px' }} />
              <p style={{ fontSize: '13px', color: 'var(--gray-600)', margin: 0 }}>No notifications yet</p>
            </div>
          ) : (
            notifications.map((n) => (
              <div
                key={n.id}
                onClick={() => { if (!n.read_at) markRead(n.id); }}
                style={{
                  padding: '12px 18px',
                  borderBottom: '1px solid var(--gray-100)',
                  background: n.read_at ? '#fff' : 'var(--gray-50)',
                  cursor: n.read_at ? 'default' : 'pointer',
                  display: 'flex',
                  gap: '10px',
                  alignItems: 'flex-start',
                }}
              >
                <div style={{
                  width: '7px',
                  height: '7px',
                  borderRadius: '50%',
                  background: n.read_at ? 'transparent' : 'var(--accent)',
                  flexShrink: 0,
                  marginTop: '5px',
                }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--gray-900)', marginBottom: '2px' }}>
                    {n.title}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--gray-600)', lineHeight: 1.5, marginBottom: '4px' }}>
                    {n.body}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--gray-300)' }}>
                    {formatTimeAgo(n.created_at)}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </>
  );
}

function NotificationBell(): JSX.Element {
  const [open, setOpen] = useState(false);
  const unreadCount = useNotificationStore((s) => s.unreadCount);

  return (
    <div style={{ position: 'relative' }}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label="Notifications"
        style={{
          position: 'relative',
          width: '36px',
          height: '36px',
          borderRadius: '10px',
          background: open ? 'var(--gray-100)' : 'transparent',
          border: 'none',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--gray-700)',
          flexShrink: 0,
        }}
      >
        <HiOutlineBell size={20} />
        {unreadCount > 0 && (
          <span style={{
            position: 'absolute',
            top: '4px',
            right: '4px',
            minWidth: '16px',
            height: '16px',
            borderRadius: '8px',
            background: 'var(--accent)',
            color: '#fff',
            fontSize: '10px',
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '0 3px',
            lineHeight: 1,
          }}>
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>
      {open && <NotificationPanel onClose={() => setOpen(false)} />}
    </div>
  );
}

function AuthedApp({ role }: { role: string }): JSX.Element {
  const isWorker = role === 'worker';
  const fetchNotifications = useNotificationStore((s) => s.fetch);
  const unreadCount = useNotificationStore((s) => s.unreadCount);
  const prevUnreadRef = useRef<number | null>(null);

  useEffect(() => {
    fetchNotifications();
    const id = setInterval(fetchNotifications, 30_000);
    return () => clearInterval(id);
  }, [fetchNotifications]);

  useEffect(() => {
    if (prevUnreadRef.current === null) {
      prevUnreadRef.current = unreadCount;
      return;
    }
    if (unreadCount > prevUnreadRef.current) {
      const delta = unreadCount - prevUnreadRef.current;
      toast.info(`${delta} new notification${delta === 1 ? '' : 's'}`, { duration: 4000 });
    }
    prevUnreadRef.current = unreadCount;
  }, [unreadCount]);

  const user = useAuthStore((s) => s.user);
  const clearSession = useAuthStore((s) => s.clearSession);
  async function handleLogout(): Promise<void> {
    await logout();
    clearSession();
  }

  return (
    <AppShell
      nav={isWorker ? WORKER_NAV : ENTERPRISE_NAV}
      footerLinks={FOOTER_LINKS}
      menuLinks={MENU_LINKS}
      search={<GlobalSearch />}
      topbarExtras={<NotificationBell />}
      user={user}
      onSignOut={handleLogout}
    >
          {/* While a page's code downloads, its shape shows instead of a blank screen. */}
          <Suspense fallback={<SkeletonPage />}>
          <Routes>
            {isWorker ? (
              <>
                <Route path="/" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
                <Route path="/payments" element={<ProtectedRoute><PaymentHistory /></ProtectedRoute>} />
                <Route path="/wallet" element={<ProtectedRoute><Wallet /></ProtectedRoute>} />
                <Route path="/kyc" element={<ProtectedRoute><KYC /></ProtectedRoute>} />
                <Route path="/profile" element={<ProtectedRoute><WorkerProfile /></ProtectedRoute>} />
                <Route path="/settings" element={<ProtectedRoute><Settings /></ProtectedRoute>} />
                <Route path="/support" element={<ProtectedRoute><Support /></ProtectedRoute>} />
              </>
            ) : (
              <>
                <Route path="/" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
                <Route path="/payments" element={<ProtectedRoute><Payments /></ProtectedRoute>} />
                <Route path="/schedules" element={<ProtectedRoute><Schedules /></ProtectedRoute>} />
                <Route path="/escrows" element={<ProtectedRoute><Escrows /></ProtectedRoute>} />
                <Route path="/workers" element={<ProtectedRoute><Workers /></ProtectedRoute>} />
                <Route path="/profile" element={<ProtectedRoute><Profile /></ProtectedRoute>} />
                <Route path="/settings" element={<ProtectedRoute><Settings /></ProtectedRoute>} />
                <Route path="/support" element={<ProtectedRoute><Support /></ProtectedRoute>} />
              </>
            )}
            {(isWorker ? ENTERPRISE_ONLY_PATHS : WORKER_ONLY_PATHS).map((p) => (
              <Route key={p} path={p} element={<Navigate to="/" replace />} />
            ))}
            <Route path="/login" element={<Navigate to="/" replace />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
          </Suspense>
    </AppShell>
  );
}

/** Where platform admins work. The dashboard has nothing for them: an admin signing in here is sent there. */
const ADMIN_CONSOLE_URL = import.meta.env.VITE_ADMIN_URL ?? 'http://localhost:3200';

function AdminElsewhere(): JSX.Element {
  return (
    <div className="auth-page">
      <div className="auth-card">
        <img src="/images/logo.png" alt="Funti3rPay" className="auth-logo" />
        <h2>Platform admins use the admin console</h2>
        <p className="auth-subtitle">This dashboard is for enterprises and workers, so you have been signed out here.</p>
        <a className="btn-cta" href={ADMIN_CONSOLE_URL}>Open the admin console</a>
      </div>
    </div>
  );
}

export default function App(): JSX.Element {
  const token = useAuthStore((s) => s.accessToken);
  const user = useAuthStore((s) => s.user);
  const initializeFromStorage = useAuthStore((s) => s.initializeFromStorage);

  useEffect(() => {
    initializeFromStorage();
  }, [initializeFromStorage]);

  const isAuthenticated = token || hasToken();
  const role = user?.role ?? 'enterprise';

  // A platform admin is signed out here at once and pointed at the admin console. Remembered in state so the message
  // stays on screen after the session is gone.
  const clearSession = useAuthStore((s) => s.clearSession);
  const [adminSignedOut, setAdminSignedOut] = useState(false);
  useEffect(() => {
    if (role !== 'admin' || !isAuthenticated) return;
    setAdminSignedOut(true);
    void logout().finally(clearSession);
  }, [role, isAuthenticated, clearSession]);
  if (adminSignedOut || (isAuthenticated && role === 'admin')) return <AdminElsewhere />;

  return (
    <BrowserRouter>
      <Toaster position="top-right" richColors closeButton />
      <ErrorBoundary>
      <Suspense fallback={null}>
      <Routes>
        {/* Always-public pages */}
        <Route path="/terms" element={<Terms />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/compliance" element={<Compliance />} />
        <Route path="/help" element={<HelpCenter />} />
        <Route path="/proof" element={<Proof />} />
        <Route path="/recovery/start" element={<RecoveryStart />} />
        <Route path="/recovery/verify" element={<RecoveryVerify />} />

        {!isAuthenticated ? (
          <>
            <Route path="/" element={<Landing />} />
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            {APP_PATHS.map((p) => <Route key={p} path={p} element={<RedirectToLogin />} />)}
            <Route path="*" element={<NotFound publicNav />} />
          </>
        ) : (
          <>
            {/* An invite link opened while signed in; without one this is just the dashboard. */}
            <Route path="/register" element={<AcceptInvite />} />
            <Route path="/*" element={<AuthedApp role={role} />} />
          </>
        )}
      </Routes>
      </Suspense>
      </ErrorBoundary>
    </BrowserRouter>
  );
}
