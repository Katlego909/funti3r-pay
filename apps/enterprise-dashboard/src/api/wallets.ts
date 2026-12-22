/** One asset balance of a wallet, as the wallet endpoints report it (Horizon's shape, the fields the dashboard reads). */
export interface WalletBalance {
  asset_type: string;
  asset_code?: string;
  balance: string;
}

/** What GET /wallets/company/deposit answers: where and in what the company sends money to fund its wallet. */
export interface DepositInfo {
  address: string;
  network: 'mainnet' | 'testnet';
  /** USDC first (with its issuer), then XLM. */
  assets: Array<{ code: string; issuer?: string }>;
  balances: WalletBalance[];
}

/** What GET /wallets/:userId and GET /wallets/company answer. */
export interface WalletResponse {
  userId?: string;
  walletType?: string;
  address?: string | null;
  balances?: WalletBalance[];
  /** False while the address has no account on the network (never paid); absent when that could not be checked. */
  activated?: boolean;
}

/** True when there is an address but its balance could not be read: not the same as an empty wallet. */
export const balanceUnknown = (w: { address?: string | null; activated?: boolean }): boolean =>
  !!w.address && w.activated === undefined;
