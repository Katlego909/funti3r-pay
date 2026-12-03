import { api } from '@funti3r/web-core';
import { isAxiosError } from 'axios';

export interface Payment {
  id: string;
  enterprise_id: string;
  worker_id: string;
  worker_email?: string;
  // Who paid: shown to the worker. Only /payouts/recent includes these.
  enterprise_email?: string;
  company_name?: string | null;
  amount: number;
  currency: string;
  status: string;
  rail: string;
  stellar_tx_hash?: string;
  failure_reason?: string;
  created_at: string;
  updated_at: string;
}

export interface PaymentSummary {
  totalCount: number;
  successRate: number;
  byStatus: Record<string, number>;
  byCurrency: Record<string, number>;
  completedVolumeUsd: number;
}

export async function getXlmPrice(): Promise<number> {
  try {
    const { data } = await api.get<{ usd: number }>('/payouts/xlm-price');
    return data.usd || 0;
  } catch {
    return 0;
  }
}

export async function getSummary(): Promise<PaymentSummary> {
  const { data } = await api.get<PaymentSummary>('/payouts/summary');
  return data;
}

export async function getRecentPayments(limit = 10): Promise<Payment[]> {
  const { data } = await api.get<{ payments: Payment[] }>('/payouts/recent', { params: { limit } });
  return data.payments;
}

export async function listPayments(params: {
  workerId?: string;
  status?: string;
  limit?: number;
  offset?: number;
}): Promise<{ payments: Payment[]; total: number }> {
  const { data } = await api.get<{ payments: Payment[]; total: number }>('/payouts', { params });
  return data;
}

/** Every payment matching the filter, fetched a page at a time. */
export async function listAllPayments(params: { workerId?: string; status?: string } = {}): Promise<Payment[]> {
  const out: Payment[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = await listPayments({ ...params, limit: 100, offset });
    out.push(...page.payments);
    if (page.payments.length < 100 || out.length >= page.total) return out;
  }
}

export async function initiatePayment(payload: {
  workerId: string;
  amount?: number;
  amountUsd?: number;
  currency?: string;
  memo?: string;
  idempotencyKey?: string;
}): Promise<{ paymentId: string; status: string; currency?: string; amount?: number; usdAmount?: number; stellarTxHash?: string }> {
  const { data } = await api.post('/payouts', payload);
  return data;
}

/** Live USD→currency rates for the supported payout currencies (USDC = 1). */
export async function getFxRates(): Promise<Record<string, number>> {
  try {
    const { data } = await api.get<{ rates: Record<string, number> }>('/payouts/fx');
    return data.rates ?? {};
  } catch {
    return {};
  }
}

/**
 * Whether a failed payout request is over, so the next attempt should get a new idempotency key. Anything without a
 * clear answer (no response, a gateway 5xx, a 409 "still processing") may still pay: keep the key so a retry is
 * recognised as the same payment instead of becoming a second one.
 */
export function isFinalPayoutError(err: unknown): boolean {
  if (!isAxiosError<{ status?: string }>(err) || !err.response) return false;
  const { status, data } = err.response;
  if (status === 409) return false;
  return status < 500 || data?.status === 'failed';
}

export interface BatchItemResult {
  workerId: string;
  amount: number;
  currency: string;
  /** submitted: sent, awaiting its on-chain confirmation; pending_claim: held as a claimable balance. */
  status: 'completed' | 'pending_claim' | 'submitted' | 'failed';
  stellarTxHash?: string;
  error?: string;
}

export interface BatchResult {
  batchId: string;
  status: 'completed' | 'partial' | 'failed' | 'processing';
  totalRequested: number;
  /** Payments whose money moved, including those held as a claimable balance (counted again in pendingClaimCount). */
  completedCount: number;
  failedCount: number;
  submittedCount: number;
  pendingClaimCount: number;
  results: BatchItemResult[];
}

export async function initiateBatchPayment(payload: {
  items: Array<{ workerId: string; amountUsd: number; memo?: string }>;
  idempotencyKey?: string;
}): Promise<BatchResult> {
  // 207 (partial) is a non-2xx the axios client would reject; accept it.
  const { data } = await api.post('/payouts/batch', payload, {
    validateStatus: (s) => s === 201 || s === 207,
  });
  return data;
}

export async function getPayment(id: string): Promise<Payment> {
  const { data } = await api.get<Payment>(`/payouts/${id}`);
  return data;
}

// --- Worker payout-currency preference (used by worker Wallet page) ---

export interface PayoutCurrency { code: string; name: string; symbol: string; kind: string }

export async function getPayoutCurrencies(): Promise<PayoutCurrency[]> {
  try {
    const { data } = await api.get<{ currencies: PayoutCurrency[] }>('/payouts/currencies');
    return data.currencies ?? [];
  } catch {
    return [];
  }
}

export async function getPreferredCurrency(userId: string): Promise<string> {
  try {
    const { data } = await api.get<{ preferred_currency?: string }>(`/users/${userId}`);
    return (data.preferred_currency || 'USDC').toUpperCase();
  } catch {
    return 'USDC';
  }
}

export async function setPreferredCurrency(currency: string): Promise<string> {
  const { data } = await api.put<{ preferredCurrency: string }>('/users/me/preferred-currency', { currency });
  return data.preferredCurrency;
}
