import { useEffect, useState } from 'react';
import { HiOutlineArrowTopRightOnSquare } from 'react-icons/hi2';
import { useAuthStore, api } from '@funti3r/web-core';
import { IS_MAINNET, StatusBadge } from '@funti3r/ui';
import { useDisplayCurrency } from '../hooks/useDisplayCurrency.js';
import { balanceUnknown, type WalletResponse } from '../api/wallets.js';
import AddFunds from './AddFunds.js';
import AddressBox from './AddressBox.js';
import './WalletInfo.css';

export default function WalletInfo(): JSX.Element | null {
  const user = useAuthStore((s) => s.user);
  const dc = useDisplayCurrency();
  const [wallet, setWallet] = useState<WalletResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!user?.userId) return;

    async function fetchWallet(): Promise<void> {
      try {
        const { data } = await api.get<WalletResponse>(`/wallets/${user!.userId}`);
        setWallet(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load wallet');
      } finally {
        setLoading(false);
      }
    }

    fetchWallet();
  }, [user]);

  if (loading) return <div className="wallet-info loading">Loading wallet...</div>;
  if (error) return <div className="wallet-info loading" style={{ color: '#ef4444' }}>{error}</div>;
  if (!wallet) return null;

  // The whole wallet as one figure in the viewer's currency (not just the XLM line).
  const parts = (wallet.balances ?? []).map((b) =>
    dc.convert(parseFloat(b.balance), b.asset_type === 'native' ? 'XLM' : (b.asset_code ?? '')));
  const balanceTotal = parts.every((v) => v !== null) ? (parts as number[]).reduce((sum, v) => sum + v, 0) : null;
  const address = wallet.address;
  const isEnterprise = user?.role !== 'worker';

  return (
    <div className="wallet-info">
      <div className="wallet-details">
        <div className="detail-item" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <label>Type</label>
            <span style={{ display: 'block', marginTop: 4 }}>Platform (Custodial)</span>
          </div>
          {wallet.activated !== undefined && (
            <StatusBadge variant={wallet.activated ? 'completed' : 'pending'}>
              {wallet.activated ? 'Active' : 'Not activated'}
            </StatusBadge>
          )}
        </div>

        <div className="detail-item">
          <label>Balance</label>
          <span className="xlm-amount">{!balanceUnknown(wallet) && balanceTotal !== null ? dc.formatValue(balanceTotal) : '—'}</span>
          {balanceUnknown(wallet) && <span style={{ fontSize: '0.8rem', color: 'var(--gray-600)' }}>Could not read your balance just now. Try again shortly.</span>}
        </div>

        {address && (
          <div className="detail-item">
            <label>Stellar Account</label>
            <AddressBox address={address} onExplorer={wallet.activated !== false} />
            {wallet.activated === false && (
              <p style={{ margin: '6px 0 0', fontSize: '0.8rem', color: 'var(--gray-600)' }}>
                {isEnterprise ? 'Activates when you first add funds.' : 'Activates with your first payment. Nothing for you to do.'}
              </p>
            )}
          </div>
        )}

        {wallet.balances && wallet.balances.length > 1 && (
          <div className="detail-item">
            <label>Assets</label>
            <div className="assets-list">
              {wallet.balances.map((b, i) => (
                <div key={i} className="asset">
                  <span className="asset-code">{b.asset_code || 'XLM'}</span>
                  <span className="asset-balance">{parseFloat(b.balance).toLocaleString('en-US', { maximumFractionDigits: 7 })}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {isEnterprise && <AddFunds />}

        {/* Testnet funding for enterprise only */}
        {isEnterprise && address && !IS_MAINNET && (
          <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '14px 16px' }}>
            <p style={{ margin: '0 0 4px', fontSize: '0.82rem', fontWeight: 600, color: '#1d4ed8' }}>Fund with Friendbot (Testnet)</p>
            <p style={{ margin: '0 0 10px', fontSize: '0.79rem', color: '#3b82f6' }}>
              Click below to receive 10,000 free XLM on the Stellar testnet.
            </p>
            <a
              href={`https://friendbot.stellar.org/?addr=${address}`}
              target="_blank"
              rel="noopener noreferrer"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 14px', background: '#1d4ed8', color: '#fff', borderRadius: '6px', textDecoration: 'none', fontSize: '0.82rem', fontWeight: 600 }}
            >
              Fund via Friendbot <HiOutlineArrowTopRightOnSquare size={13} />
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
