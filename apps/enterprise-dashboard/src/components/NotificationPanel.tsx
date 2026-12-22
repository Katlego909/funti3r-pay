import { useAuthStore } from '@funti3r/web-core';
import { useNavigate } from 'react-router-dom';
import {
  HiOutlineBanknotes, HiOutlineBell, HiOutlineChevronRight, HiOutlineExclamationTriangle, HiOutlineLockClosed,
  HiOutlineShieldCheck, HiOutlineUsers,
} from 'react-icons/hi2';
import type { AppNotification } from '../api/notifications.js';
import { notificationKind, notificationTarget, type NotificationKind } from '../lib/notificationTarget.js';
import { useNotificationStore } from '../store/notificationStore.js';

const LOOKS: Record<NotificationKind, { Icon: typeof HiOutlineBell; color: string }> = {
  money: { Icon: HiOutlineBanknotes, color: '#059669' },
  problem: { Icon: HiOutlineExclamationTriangle, color: '#dc2626' },
  escrow: { Icon: HiOutlineLockClosed, color: '#7c3aed' },
  team: { Icon: HiOutlineUsers, color: '#2563eb' },
  security: { Icon: HiOutlineShieldCheck, color: '#b45309' },
};

function formatTimeAgo(dateStr: string): string {
  const mins = Math.floor((Date.now() - new Date(dateStr).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export default function NotificationPanel({ onClose }: { onClose: () => void }): JSX.Element {
  const { notifications, unreadCount, loading, markRead, markAllRead } = useNotificationStore();
  const navigate = useNavigate();
  const role = useAuthStore((s) => s.user?.role ?? 'enterprise');

  function openNotification(n: AppNotification): void {
    if (!n.read_at) void markRead(n.id);
    const target = notificationTarget(n, role);
    if (!target) return;
    onClose();
    navigate(target);
  }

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
            notifications.map((n) => {
              const { Icon, color } = LOOKS[notificationKind(n.type)];
              const goes = !!notificationTarget(n, role);
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => openNotification(n)}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    fontFamily: 'inherit',
                    padding: '12px 18px',
                    border: 'none',
                    borderBottom: '1px solid var(--gray-100)',
                    background: n.read_at ? '#fff' : 'var(--gray-50)',
                    cursor: goes || !n.read_at ? 'pointer' : 'default',
                    display: 'flex',
                    gap: '10px',
                    alignItems: 'flex-start',
                  }}
                >
                  <Icon size={18} style={{ color, flexShrink: 0, marginTop: '1px' }} />
                  <span style={{ flex: 1, minWidth: 0, display: 'block' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 700, color: 'var(--gray-900)', marginBottom: '2px' }}>
                      {n.title}
                      {!n.read_at && <span aria-label="Unread" style={{ width: '7px', height: '7px', borderRadius: '50%', background: 'var(--accent)' }} />}
                    </span>
                    <span style={{ display: 'block', fontSize: '12px', color: 'var(--gray-600)', lineHeight: 1.5, marginBottom: '4px' }}>
                      {n.body}
                    </span>
                    <span title={new Date(n.created_at).toLocaleString()} style={{ display: 'block', fontSize: '11px', color: 'var(--gray-500)' }}>
                      {formatTimeAgo(n.created_at)}
                    </span>
                  </span>
                  {goes && <HiOutlineChevronRight size={14} style={{ color: 'var(--gray-500)', flexShrink: 0, marginTop: '3px' }} />}
                </button>
              );
            })
          )}
        </div>
      </div>
    </>
  );
}
