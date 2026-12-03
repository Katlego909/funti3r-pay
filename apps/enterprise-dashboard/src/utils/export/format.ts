/** Small formatters shared by the exports. */

export const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleString() : '');

export const day = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString() : '');

/** A 64-character hash does not fit a page column; the PDF shows its ends, the CSV carries the whole thing. */
export const shortHash = (h: string | null): string => (h ? `${h.slice(0, 8)}…${h.slice(-8)}` : '');

/** "Company Name — email", falling back to just the email when no company name is set. */
export function formatCompanyLabel(companyName: string | null | undefined, email: string): string {
  return companyName ? `${companyName} — ${email}` : email;
}
