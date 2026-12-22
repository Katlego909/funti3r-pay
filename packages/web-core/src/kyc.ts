/**
 * The KYC status to show a person. On testnet with auto-approve on, compliance answers `verified` for an account that
 * never submitted anything, so that payments work; on screen that account is `none`, not verified.
 */
export function shownKyc<T extends { status: string; basis?: string }>(kyc: T): T {
  return kyc.basis === 'no-submission' ? { ...kyc, status: 'none' } : kyc;
}

/** `shownKyc` over a bulk status answer. */
export function shownKycAll<T extends { status: string; basis?: string }>(statuses: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(statuses).map(([id, kyc]) => [id, shownKyc(kyc)]));
}
