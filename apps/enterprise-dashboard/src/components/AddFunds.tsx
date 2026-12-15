import { useState, type ReactNode } from 'react';
import { HiOutlineExclamationTriangle } from 'react-icons/hi2';
import { api, apiErrorMessage } from '@funti3r/web-core';
import { CopyButton } from '@funti3r/ui';
import type { DepositInfo } from '../api/wallets.js';
import AddressBox from './AddressBox.js';

const short = (s: string): string => `${s.slice(0, 6)}…${s.slice(-6)}`;

/**
 * How a company adds money: it sends USDC (or XLM) on the Stellar network to its own wallet address. The details are
 * fetched only when asked for, because fetching them makes sure the wallet can receive USDC (on mainnet that creates
 * the account, its reserves paid by the platform).
 */
export default function AddFunds(): JSX.Element {
  const [info, setInfo] = useState<DepositInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function load(): Promise<void> {
    setLoading(true);
    setError('');
    try {
      const { data } = await api.get<DepositInfo>('/wallets/company/deposit');
      setInfo(data);
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not prepare your wallet for deposits. Try again shortly.'));
    } finally {
      setLoading(false);
    }
  }

  if (!info) {
    return (
      <div className="detail-item">
        <label>Add funds</label>
        <span className="add-funds-hint">Send USDC to your company wallet to fund payouts and escrows.</span>
        <div>
          <button type="button" className="btn-secondary" onClick={load} disabled={loading}>
            {loading ? 'Preparing…' : 'Show deposit details'}
          </button>
        </div>
        {error && <span role="alert" className="add-funds-warning error">{error}</span>}
      </div>
    );
  }

  const usdc = info.assets.find((a) => a.code === 'USDC');
  const rows: Array<[string, ReactNode]> = [
    ['Send', 'USDC (or XLM)'],
    ['Network', 'Stellar only'],
    ['Memo', 'Not needed'],
  ];
  if (usdc?.issuer) {
    rows.push(['USDC issuer', (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        {short(usdc.issuer)}{info.network === 'testnet' && ' (testnet)'}
        <CopyButton text={usdc.issuer} title="Copy USDC issuer" size={13} />
      </span>
    )]);
  }

  return (
    <div className="detail-item" data-testid="add-funds">
      <label>Add funds</label>
      <AddressBox address={info.address} />
      <div className="assets-list">
        {rows.map(([name, value]) => (
          <div key={name} className="asset">
            <span className="asset-code">{name}</span>
            <span className="asset-balance">{value}</span>
          </div>
        ))}
      </div>
      <span role="note" className="add-funds-warning">
        <HiOutlineExclamationTriangle size={14} style={{ flexShrink: 0 }} />
        Money sent on any other network (such as Ethereum or Tron) cannot be recovered.
      </span>
    </div>
  );
}
