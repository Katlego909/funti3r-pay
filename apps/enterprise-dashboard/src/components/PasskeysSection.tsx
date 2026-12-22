import { useState } from 'react';
import { toast } from 'sonner';
import { HiOutlineKey, HiOutlinePlus, HiOutlineTrash } from 'react-icons/hi2';
import { addPasskey, apiErrorMessage, listPasskeys, removePasskey, useLoad, type PasskeyInfo } from '@funti3r/web-core';
import { ConfirmDialog } from '@funti3r/ui';
import { field } from '../pages/settings/styles.js';

const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'never');

/** The account's passkeys: add one for this device, remove a lost device's. The last one cannot be removed. */
export default function PasskeysSection({ email }: { email: string }): JSX.Element {
  const passkeys = useLoad(listPasskeys, [], { fallbackError: 'Could not load your passkeys' });
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<PasskeyInfo | null>(null);

  async function add(): Promise<void> {
    setBusy(true);
    try {
      await addPasskey(email, label);
      setLabel('');
      toast.success('Passkey added for this device.');
      await passkeys.reload();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not add the passkey';
      toast.error(/cancel|abort|not allowed/i.test(msg) ? 'Passkey prompt cancelled.' : apiErrorMessage(err, msg));
    } finally {
      setBusy(false);
    }
  }

  async function remove(p: PasskeyInfo): Promise<void> {
    setRemoving(null);
    try {
      await removePasskey(p.id);
      toast.success('Passkey removed.');
      await passkeys.reload();
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not remove the passkey'));
    }
  }

  const list = passkeys.data ?? [];
  return (
    <div>
      {passkeys.error && <div className="status-detail" style={{ color: 'var(--danger)' }}>{passkeys.error}</div>}
      {list.map((p) => (
        <div key={p.id} className="status-item" style={{ cursor: 'default' }}>
          <HiOutlineKey size={18} style={{ color: 'var(--gray-600)' }} />
          <div>
            <div className="status-name">{p.label ?? 'Passkey'}</div>
            <div className="status-detail">Added {when(p.createdAt)} · last used {when(p.lastUsedAt)}</div>
          </div>
          {list.length > 1 && (
            <button type="button" className="btn-secondary" style={{ marginLeft: 'auto' }} aria-label={`Remove ${p.label ?? 'passkey'}`} onClick={() => setRemoving(p)}>
              <HiOutlineTrash size={16} />
            </button>
          )}
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <input
          type="text" value={label} maxLength={60} placeholder="Name this device (optional)"
          onChange={(e) => setLabel(e.target.value)} aria-label="Passkey name" style={{ ...field, flex: 1, width: 'auto', background: '#fff' }}
        />
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void add()}>
          <HiOutlinePlus size={16} /> {busy ? 'Adding…' : 'Add a passkey'}
        </button>
      </div>
      <ConfirmDialog
        open={removing !== null}
        title="Remove this passkey?"
        message={`${removing?.label ?? 'This passkey'} will no longer sign in to your account. Do this for a lost or replaced device.`}
        confirmLabel="Remove" danger
        onConfirm={() => removing && void remove(removing)}
        onCancel={() => setRemoving(null)}
      />
    </div>
  );
}
