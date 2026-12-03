/** One asset balance of a wallet, as the wallet endpoints report it (Horizon's shape, the fields the dashboard reads). */
export interface WalletBalance {
  asset_type: string;
  asset_code?: string;
  balance: string;
}

/** What GET /wallets/:userId and GET /wallets/company answer. */
export interface WalletResponse {
  userId?: string;
  walletType?: string;
  address?: string | null;
  balances?: WalletBalance[];
}
