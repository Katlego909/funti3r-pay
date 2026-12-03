/** The income statement PDF: what a worker received in a period, with a total per currency. */
import { BRAND, brandedDoc, brandTable, finishBranded, FOOTER_H, lastTableBottom, testnetBanner } from '../pdf.js';

export interface IncomeStatementData {
  workerEmail: string;
  from: Date;
  to: Date;
  /** Completed payments received in the period. */
  payments: Array<{ createdAt: string; payer: string; amount: number; currency: string; txHash?: string | null }>;
  /** Today's USD value of `amount` of `currency`, null when no rate is known. */
  toUsdToday: (amount: number, currency: string) => number | null;
  isMainnet: boolean;
  explorerUrl: string;
}

/**
 * A statement of income received over a period, for a loan, lease or visa application. Every line carries its Stellar
 * transaction hash, so anyone can check it on the public ledger. Amounts are what arrived; payments do not record their
 * USD value at the time, so the USD total is labelled as today's value.
 */
export async function generateIncomeStatement(s: IncomeStatementData): Promise<void> {
  const { doc, autoTable, logo, W, top, margin } = await brandedDoc('portrait');
  const H = doc.internal.pageSize.getHeight();
  const M = 48;
  const day = (d: Date | string): string => new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const num = (n: number): string => n.toLocaleString(undefined, { maximumFractionDigits: 7 });
  let y = top - 8;

  if (!s.isMainnet) y = testnetBanner(doc, M, y, W - M * 2, 'STELLAR TEST NETWORK: NOT REAL MONEY. NOT VALID AS PROOF OF INCOME.');

  // Who and when, as label/value pairs.
  const facts: Array<[string, string]> = [
    ['ACCOUNT', s.workerEmail],
    ['PERIOD', `${day(s.from)} to ${day(s.to)}`],
    ['ISSUED', new Date().toLocaleString()],
  ];
  const colW = (W - M * 2) / facts.length;
  facts.forEach(([label, value], i) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...BRAND.accent);
    doc.text(label, M + i * colW, y + 6);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(...BRAND.ink);
    doc.text(value, M + i * colW, y + 20, { maxWidth: colW - 10 });
  });
  y += 40;

  // Totals per currency, then an indicative USD total.
  const totals = new Map<string, number>();
  for (const p of s.payments) totals.set(p.currency, (totals.get(p.currency) ?? 0) + p.amount);
  let usd = 0;
  let unpriced = false;
  for (const [cur, amt] of totals) {
    const v = s.toUsdToday(amt, cur);
    if (v === null) unpriced = true;
    else usd += v;
  }
  const totalRows: string[][] = [...totals].map(([cur, amt]) => [`Total received in ${cur}`, `${num(amt)} ${cur}`]);
  totalRows.push(['Payments received', String(s.payments.length)]);
  if (totals.size > 0) {
    totalRows.push([
      `Approximate value in USD at today's rates${unpriced ? ' (excludes currencies with no rate)' : ''}`,
      `$${usd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    ]);
  }
  autoTable(doc, {
    startY: y,
    body: totalRows,
    ...brandTable,
    styles: { ...brandTable.styles, fontSize: 9.5, cellPadding: 6 },
    columnStyles: { 0: { fontStyle: 'bold', textColor: BRAND.primary }, 1: { halign: 'right', fontStyle: 'bold' } },
    margin: margin(M),
  });
  y = lastTableBottom(doc) + 18;

  autoTable(doc, {
    startY: y,
    head: [['Date', 'Paid by', 'Amount', 'Stellar transaction']],
    body: s.payments.map((p) => [day(p.createdAt), p.payer, `${num(p.amount)} ${p.currency}`, p.txHash ?? '—']),
    ...brandTable,
    styles: { ...brandTable.styles, fontSize: 8, cellPadding: 4, overflow: 'linebreak' },
    // The hash column must hold 64 Courier characters on one line (~250pt at 6.5pt) so it can be copied whole.
    columnStyles: { 0: { cellWidth: 62 }, 1: { cellWidth: 100 }, 2: { cellWidth: 75 }, 3: { font: 'courier', fontSize: 6.5 } },
    margin: margin(M),
  });
  y = lastTableBottom(doc) + 20;
  if (y > H - FOOTER_H - 40) {
    doc.addPage();
    y = top;
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...BRAND.muted);
  const note =
    `Each payment settled on the Stellar ${s.isMainnet ? 'public network' : 'test network'}. ` +
    `Verify any line at ${s.explorerUrl}/tx/ followed by its transaction. Amounts are what the account received.`;
  doc.text(doc.splitTextToSize(note, W - M * 2), M, y);

  // Local dates: toISOString would name a period starting 1 Jan after 31 Dec east of GMT.
  const ymd = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const file = `funti3rpay-income-statement-${ymd(s.from)}-to-${ymd(s.to)}.pdf`;
  finishBranded(doc, logo, 'Income Statement', `${day(s.from)} to ${day(s.to)}`, file, M);
}
