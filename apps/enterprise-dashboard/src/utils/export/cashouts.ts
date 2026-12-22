/** A worker's MoneyGram cash-outs: CSV and PDF. */
import { exportCSV } from '@funti3r/ui';
import { exportPDF, filenameTimestamp } from '../pdf.js';
import { shortHash } from './format.js';

export interface ExportCashout {
  createdAt: string;
  completedAt: string | null;
  status: string;
  receiveAmount: string | null;
  receiveCurrency: string | null;
  destinationCountry: string | null;
  referenceNumber: string | null;
  sendUsdc: string | null;
  fee: string | null;
  feeCurrency: string | null;
  xlmSpent: number | null;
  soldCurrency?: string | null;
  soldAmount?: number | null;
  settlementHash: string | null;
  sandbox: boolean;
}

const CASHOUT_HEADERS = ['Date', 'Status', 'Recipient Collects', 'Country', 'Pickup Reference', 'Sent (USDC)', 'Fee', 'Converted From', 'Settlement Tx', 'Mode'];
const cashoutRow = (c: ExportCashout): (string | number)[] => [
  new Date(c.createdAt).toLocaleString(),
  c.status,
  c.receiveAmount ? `${c.receiveAmount}${c.receiveCurrency ? ` ${c.receiveCurrency}` : ''}` : '',
  c.destinationCountry ?? '',
  c.referenceNumber ?? '',
  c.sendUsdc ?? '',
  c.fee ? `${c.fee}${c.feeCurrency ? ` ${c.feeCurrency}` : ''}` : '',
  c.xlmSpent != null ? `${c.xlmSpent} XLM` : c.soldAmount != null ? `${c.soldAmount} ${c.soldCurrency}` : '',
  c.settlementHash ?? '',
  c.sandbox ? 'Sandbox (no cash dispensed)' : 'Live',
];

export function exportCashoutsCSV(cashouts: ExportCashout[]): void {
  exportCSV(CASHOUT_HEADERS, cashouts.map(cashoutRow), `funti3rpay-cashouts-${filenameTimestamp()}.csv`);
}
export function exportCashoutsPDF(cashouts: ExportCashout[]): Promise<void> {
  const rows = cashouts.map((c) => {
    const row = cashoutRow(c);
    row[8] = shortHash(c.settlementHash);
    return row;
  });
  return exportPDF(
    'Cash-out Report',
    new Date().toLocaleDateString(),
    CASHOUT_HEADERS,
    rows,
    `funti3rpay-cashouts-${filenameTimestamp()}.pdf`,
    { 1: { cellWidth: 'wrap' }, 3: { cellWidth: 'wrap' }, 5: { cellWidth: 'wrap' }, 7: { cellWidth: 'wrap' } },
  );
}
