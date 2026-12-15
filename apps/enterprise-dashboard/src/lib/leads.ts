/**
 * Lead capture for the marketing site: posts to a Google Apps Script web app
 * (source in leads-apps-script/Code.gs) that appends to the "Funti3r Pay
 * Waitlist" sheet. Sent as text/plain so the browser makes a simple request
 * with no CORS preflight, which Apps Script cannot answer.
 */

const LEADS_ENDPOINT = import.meta.env.VITE_LEADS_ENDPOINT ?? '';

export type LeadType = 'demo' | 'sales' | 'waitlist';

export interface Lead {
  type: LeadType;
  email: string;
  name?: string;
  company?: string;
  message?: string;
  website?: string;
  country?: string;
  team_size?: string;
}

export type SubmitResult = 'ok' | 'duplicate' | 'error';

export async function submitLead(lead: Lead): Promise<SubmitResult> {
  if (!LEADS_ENDPOINT) {
    console.warn('VITE_LEADS_ENDPOINT is not set — lead not submitted');
    return 'error';
  }
  try {
    const res = await fetch(LEADS_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(lead),
    });
    if (!res.ok) return 'error';
    const { result } = (await res.json()) as { result?: string };
    return result === 'ok' || result === 'duplicate' ? result : 'error';
  } catch {
    return 'error';
  }
}
