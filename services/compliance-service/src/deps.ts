import type { Rows } from '@funti3r/database';
import type { SanctionsService } from './sanctions/service.js';
import type { KycProvider } from './providers/types.js';

export type Query = (sql: string, params?: unknown[]) => Promise<Rows>;

/** What the app needs from the outside world; tests pass fakes. */
export interface Deps {
  query: Query;
  /** COMPLIANCE_AUTO_APPROVE: testnet marks every clean submission approved at once. */
  autoApprove: boolean;
  sanctions: SanctionsService;
  /** How long an approval stays valid before the person must be re-verified. */
  validityDays?: number;
  /** Who decides identity; defaults to the manual provider (reviewer / testnet auto-approve). */
  provider?: KycProvider;
  /**
   * Runs the steps of one decision (the record change and its audit event) as a single database transaction, so a
   * crash between them can never leave a changed record with no trail. Defaults to running them directly.
   */
  inTransaction?: <T>(fn: (q: Query) => Promise<T>) => Promise<T>;
}
