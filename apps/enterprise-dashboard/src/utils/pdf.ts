/** The branded PDF every export is drawn on: header band, footer, table colours, and the lazily loaded PDF libraries. */
import type { jsPDF } from 'jspdf';

/** Where the table autoTable last drew ends (autotable records it on the document; its typings do not declare it). */
export function lastTableBottom(doc: jsPDF): number {
  return (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
}

// jsPDF + autotable are ~400 KB, so they load only when someone actually exports a PDF.
interface PdfLibs { jsPDF: typeof jsPDF; autoTable: typeof import('jspdf-autotable').default }

async function loadPdf(): Promise<PdfLibs> {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  return { jsPDF, autoTable };
}

// ── Branding (every PDF) ──────────────────────────────────────────────────────

export type Rgb = [number, number, number];
/** The app's colours (App.css :root): --primary, --accent, --dark, plus a light tint of the primary for table rows. */
export const BRAND = {
  primary: [66, 10, 99] as Rgb,
  accent: [254, 119, 41] as Rgb,
  ink: [10, 17, 28] as Rgb,
  muted: [107, 114, 128] as Rgb,
  tint: [249, 246, 251] as Rgb,
  rule: [232, 226, 238] as Rgb,
};
export const HEADER_H = 64;
export const FOOTER_H = 40;
/** Where content starts below the header band, on the first page and on every continuation page. */
export const CONTENT_TOP = HEADER_H + 26;
const LOGO_RATIO = 1310 / 212; // public/images/logo-wht.png

let logoPromise: Promise<string | null> | null = null;
/** The white logo as a data URL, fetched once. Null when it cannot load: the header then sets the name in type. */
function loadLogo(): Promise<string | null> {
  logoPromise ??= fetch('/images/logo-wht.png')
    .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`logo ${r.status}`))))
    .then((b) => new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(b);
    }))
    .catch(() => { logoPromise = null; return null; });
  return logoPromise;
}

/** Table colours for every autoTable: brand-purple header row, faintly tinted alternate rows. */
export const brandTable = {
  headStyles: { fillColor: BRAND.primary, textColor: [255, 255, 255] as Rgb, fontStyle: 'bold' as const },
  alternateRowStyles: { fillColor: BRAND.tint },
  styles: { textColor: [30, 30, 30] as Rgb, lineColor: BRAND.rule },
};

/** A new A4 document with what the branded header and footer need. Lay content out from `top`. */
interface BrandedDoc {
  doc: jsPDF;
  autoTable: PdfLibs['autoTable'];
  logo: string | null;
  W: number;
  top: number;
  margin: (side: number) => { top: number; bottom: number; left: number; right: number };
}

export async function brandedDoc(orientation: 'portrait' | 'landscape'): Promise<BrandedDoc> {
  const [{ jsPDF, autoTable }, logo] = await Promise.all([loadPdf(), loadLogo()]);
  const doc = new jsPDF({ orientation, unit: 'pt', format: 'a4' });
  return {
    doc,
    autoTable,
    logo,
    W: doc.internal.pageSize.getWidth(),
    top: CONTENT_TOP,
    /** autoTable margins that keep continuation pages clear of the header band and footer. */
    margin: (side: number) => ({ top: CONTENT_TOP, bottom: FOOTER_H + 12, left: side, right: side }),
  };
}

/**
 * Draws the header band (logo, title, subtitle, orange accent rule) and the footer (platform line, generated time,
 * page numbers) on every page, then downloads. Call it last, once all content is laid out.
 */
export function finishBranded(doc: jsPDF, logo: string | null, title: string, subtitle: string, filename: string, side = 32): void {
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const pages = doc.getNumberOfPages();
  const generated = `Generated ${new Date().toLocaleString()}`;

  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);

    doc.setFillColor(...BRAND.primary);
    doc.rect(0, 0, W, HEADER_H, 'F');
    doc.setFillColor(...BRAND.accent);
    doc.rect(0, HEADER_H, W, 3, 'F');
    if (logo) {
      const h = 20;
      // One alias for every page, deflated: otherwise each page embeds the raw PNG (~1 MB).
      doc.addImage(logo, 'PNG', side, (HEADER_H - h) / 2, h * LOGO_RATIO, h, 'brand-logo', 'FAST');
    } else {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(16);
      doc.setTextColor(255, 255, 255);
      doc.text('Funti3rPay', side, HEADER_H / 2 + 6);
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(255, 255, 255);
    doc.text(title, W - side, HEADER_H / 2 - 1, { align: 'right' });
    if (subtitle) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(226, 206, 240);
      doc.text(subtitle, W - side, HEADER_H / 2 + 12, { align: 'right' });
    }

    doc.setDrawColor(...BRAND.rule);
    doc.setLineWidth(0.5);
    doc.line(side, H - FOOTER_H + 8, W - side, H - FOOTER_H + 8);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...BRAND.primary);
    doc.text('Funti3rPay', side, H - 16);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...BRAND.muted);
    doc.text('  ·  Cross-border payroll on Stellar  ·  pay.funti3r.xyz', side + doc.getTextWidth('Funti3rPay'), H - 16);
    doc.text(`${generated}  ·  Page ${i} of ${pages}`, W - side, H - 16, { align: 'right' });
  }

  doc.save(filename);
}

/** Red band for anything produced on the test network, so it cannot pass as a record of real money. Returns the next y. */
export function testnetBanner(doc: jsPDF, x: number, y: number, width: number, text: string): number {
  doc.setFillColor(254, 226, 226);
  doc.roundedRect(x, y, width, 24, 4, 4, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(153, 27, 27);
  doc.text(text, x + width / 2, y + 15.5, { align: 'center' });
  return y + 36;
}

export function filenameTimestamp(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

// ── PDF ───────────────────────────────────────────────────────────────────────

export async function exportPDF(
  title: string,
  subtitle: string,
  headers: string[],
  rows: unknown[][],
  filename: string,
  columnStyles?: Record<number, { cellWidth?: 'auto' | 'wrap' | number }>,
): Promise<void> {
  const { doc, autoTable, logo, top, margin } = await brandedDoc('landscape');

  autoTable(doc, {
    startY: top,
    head: [headers],
    body: rows.map((r) => r.map((v) => (v == null ? '' : String(v)))),
    ...brandTable,
    styles: { ...brandTable.styles, fontSize: 8.5, cellPadding: 5 },
    columnStyles,
    margin: margin(32),
  });

  finishBranded(doc, logo, title, subtitle, filename);
}
