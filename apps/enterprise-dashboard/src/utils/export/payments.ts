/** Payment history: the CSV and PDF behind the Export buttons on Payments and Payment History. */
import { exportCSV } from '@funti3r/ui';
import { exportPDF, filenameTimestamp } from '../pdf.js';

export interface ExportPayment {
  id: string;
  worker_email?: string;
  worker_id: string;
  amount: string | number;
  currency: string;
  status: string;
  stellar_tx_hash?: string;
  created_at: string;
}

export const PAYMENT_HEADERS = ['ID', 'Worker', 'Amount', 'Currency', 'Status', 'Tx Hash', 'Date'];
export const paymentRow = (p: ExportPayment): (string | number)[] => [
  p.id,
  p.worker_email ?? p.worker_id,
  p.amount,
  p.currency,
  p.status,
  p.stellar_tx_hash ?? '',
  new Date(p.created_at).toLocaleString(),
];

export function exportPaymentsCSV(payments: ExportPayment[], suffix = ''): void {
  exportCSV(PAYMENT_HEADERS, payments.map(paymentRow), `funti3rpay-payments${suffix}-${filenameTimestamp()}.csv`);
}
export function exportPaymentsPDF(payments: ExportPayment[], suffix = ''): Promise<void> {
  return exportPDF(
    'Payment Report',
    new Date().toLocaleDateString(),
    PAYMENT_HEADERS,
    payments.map(paymentRow),
    `funti3rpay-payments${suffix}-${filenameTimestamp()}.pdf`,
  );
}
