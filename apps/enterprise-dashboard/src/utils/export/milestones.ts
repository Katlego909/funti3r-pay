/** Escrow milestones of a worker's wallet: CSV and PDF. */
import { exportCSV } from '@funti3r/ui';
import { exportPDF, filenameTimestamp } from '../pdf.js';
import { when, day, shortHash } from './format.js';

export interface ExportMilestone {
  escrowId: string;
  title: string;
  position: string; // "1 of 3"
  /** In the escrow's token: USDC for new escrows, XLM for earlier ones. */
  amount: number;
  tokenCode: string;
  status: string;
  expires: string;
  approvedAt: string | null;
  claimedAt: string | null;
  approveTxHash: string | null;
  claimTxHash: string | null;
  refundTxHash: string | null;
}

const MILESTONE_HEADERS = ['Escrow', 'Milestone', 'Amount', 'Token', 'Status', 'Expires', 'Approved', 'Claimed', 'Approve Tx', 'Claim Tx', 'Refund Tx'];
const milestoneRow = (m: ExportMilestone): (string | number)[] => [
  m.escrowId,
  m.position ? `${m.title} (${m.position})` : m.title,
  m.amount,
  m.tokenCode,
  m.status,
  new Date(m.expires).toLocaleDateString(),
  when(m.approvedAt),
  when(m.claimedAt),
  m.approveTxHash ?? '',
  m.claimTxHash ?? '',
  m.refundTxHash ?? '',
];

export function exportMilestonesCSV(milestones: ExportMilestone[], suffix = ''): void {
  exportCSV(MILESTONE_HEADERS, milestones.map(milestoneRow), `funti3rpay-escrow-milestones${suffix}-${filenameTimestamp()}.csv`);
}
export function exportMilestonesPDF(milestones: ExportMilestone[], suffix = ''): Promise<void> {
  const rows = milestones.map((m) => [
    shortHash(m.escrowId),
    m.position ? `${m.title} (${m.position})` : m.title,
    m.amount.toLocaleString(undefined, { maximumFractionDigits: 2 }),
    m.tokenCode,
    m.status,
    day(m.expires),
    day(m.approvedAt),
    day(m.claimedAt),
    shortHash(m.approveTxHash),
    shortHash(m.claimTxHash),
    shortHash(m.refundTxHash),
  ]);
  // Short columns (amounts, status, dates) take their content's width so a date never breaks across lines.
  return exportPDF(
    'Escrow Milestones Report',
    new Date().toLocaleDateString(),
    MILESTONE_HEADERS,
    rows,
    `funti3rpay-escrow-milestones${suffix}-${filenameTimestamp()}.pdf`,
    { 2: { cellWidth: 'wrap' }, 3: { cellWidth: 'wrap' }, 4: { cellWidth: 'wrap' }, 5: { cellWidth: 'wrap' }, 6: { cellWidth: 'wrap' }, 7: { cellWidth: 'wrap' } },
  );
}
