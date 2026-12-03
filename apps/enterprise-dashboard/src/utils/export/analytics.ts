/** The dashboard's summary and recent payments: CSV and PDF. */
import { exportCSV } from '@funti3r/ui';
import { BRAND, brandedDoc, brandTable, filenameTimestamp, finishBranded, lastTableBottom } from '../pdf.js';
import { paymentRow, PAYMENT_HEADERS, type ExportPayment } from './payments.js';

export interface ExportSummary {
  totalCount: number;
  byStatus: Record<string, number>;
  byCurrency: Record<string, number>;
  completedVolumeUsd?: number;
  successRate?: number;
}

export function exportAnalyticsCSV(summary: ExportSummary, recentPayments: ExportPayment[]): void {
  const summaryRows = [
    ['Metric', 'Value'],
    ['Total Payments', summary.totalCount],
    ['Completed', summary.byStatus['completed'] ?? 0],
    ['Failed', summary.byStatus['failed'] ?? 0],
    ['Success Rate', summary.successRate != null ? `${summary.successRate.toFixed(1)}%` : '—'],
    ['Total Volume (USD)', summary.completedVolumeUsd ?? '—'],
    ...Object.entries(summary.byCurrency ?? {}).map(([k, v]) => [`Volume ${k}`, v]),
  ];
  const separator = [[''], ['Recent Payments'], PAYMENT_HEADERS];
  const paymentRows = recentPayments.map(paymentRow);
  const all = [...summaryRows, ...separator, ...paymentRows];
  exportCSV([], all, `funti3rpay-analytics-${filenameTimestamp()}.csv`);
}

export async function exportAnalyticsPDF(summary: ExportSummary, recentPayments: ExportPayment[]): Promise<void> {
  const { doc, autoTable, logo, top, margin } = await brandedDoc('landscape');

  // Summary KPIs
  autoTable(doc, {
    startY: top,
    head: [['Metric', 'Value']],
    body: [
      ['Total Payments', summary.totalCount],
      ['Completed', summary.byStatus['completed'] ?? 0],
      ['Failed', summary.byStatus['failed'] ?? 0],
      ['Success Rate', summary.successRate != null ? `${summary.successRate.toFixed(1)}%` : '—'],
      ['Total Volume (USD)', summary.completedVolumeUsd != null
        ? `$${summary.completedVolumeUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : '—'],
      ...Object.entries(summary.byCurrency ?? {}).map(([k, v]) => [`Volume ${k}`, `${Number(v).toLocaleString(undefined, { maximumFractionDigits: 7 })} ${k}`]),
    ],
    ...brandTable,
    styles: { ...brandTable.styles, fontSize: 9 },
    columnStyles: { 0: { fontStyle: 'bold', textColor: BRAND.primary } },
    margin: margin(32),
  });

  const afterSummary = lastTableBottom(doc) + 22;
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...BRAND.primary);
  doc.text('Recent Payments', 32, afterSummary);

  autoTable(doc, {
    startY: afterSummary + 8,
    head: [PAYMENT_HEADERS],
    body: recentPayments.map(paymentRow).map((r) => r.map((v) => String(v))),
    ...brandTable,
    styles: { ...brandTable.styles, fontSize: 8 },
    margin: margin(32),
  });

  finishBranded(doc, logo, 'Analytics Report', new Date().toLocaleDateString(), `funti3rpay-analytics-${filenameTimestamp()}.pdf`);
}
