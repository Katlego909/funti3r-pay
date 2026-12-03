/** The company's workers: CSV and PDF. */
import { exportCSV } from '@funti3r/ui';
import { exportPDF, filenameTimestamp } from '../pdf.js';

export interface ExportWorker {
  id: string;
  email: string;
  first_name?: string;
  last_name?: string;
  country?: string;
  preferred_currency?: string;
  /** The worker's KYC decision from the compliance service (the Workers page loads it beside the list). */
  kyc?: { status: string };
  stellar_public_key?: string | null;
  created_at?: string;
}

const WORKER_HEADERS = ['ID', 'Email', 'Name', 'Country', 'Currency', 'KYC', 'Stellar Key', 'Joined'];
const workerRow = (w: ExportWorker): string[] => [
  w.id,
  w.email,
  [w.first_name, w.last_name].filter(Boolean).join(' ') || '—',
  w.country ?? '—',
  w.preferred_currency ?? 'USDC',
  w.kyc?.status ?? '—',
  w.stellar_public_key ?? '—',
  w.created_at ? new Date(w.created_at).toLocaleDateString() : '—',
];

export function exportWorkersCSV(workers: ExportWorker[]): void {
  exportCSV(WORKER_HEADERS, workers.map(workerRow), `funti3rpay-workers-${filenameTimestamp()}.csv`);
}
export function exportWorkersPDF(workers: ExportWorker[]): Promise<void> {
  return exportPDF('Worker Report', new Date().toLocaleDateString(), WORKER_HEADERS, workers.map(workerRow), `funti3rpay-workers-${filenameTimestamp()}.pdf`);
}
