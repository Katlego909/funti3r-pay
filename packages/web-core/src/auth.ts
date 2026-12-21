import { startRegistration, startAuthentication } from '@simplewebauthn/browser';
import { api } from './client.js';
import { useAuthStore } from './authStore.js';

const base = '/auth';

/** What every sign-in answers with: the session's account, from the server's database. */
export interface SignedIn {
  accessToken: string;
  userId: string;
  email: string;
  role: string;
  companyId?: string | null;
}

/** Keeps the session the server issued. */
function keep<T extends SignedIn>(data: T): T {
  useAuthStore.getState().setSession(
    { userId: data.userId, email: data.email, role: data.role, companyId: data.companyId ?? undefined },
    data.accessToken,
  );
  return data;
}

/** A new account's session, plus whether the invites it arrived with were linked. */
export type RegistrationResult = SignedIn & { inviteLinked?: boolean; companyInviteLinked?: boolean; companyInviteError?: string };

/**
 * Creates the account's passkey and signs in. inviteToken / companyInviteToken (if present) are linked server-side in
 * the same request (registerFinishHandler), so a dropped connection cannot leave an invite half accepted.
 */
export async function registerPasskey(email: string, role = 'enterprise', inviteToken?: string, companyInviteToken?: string): Promise<RegistrationResult> {
  const { data: options } = await api.post(`${base}/register/start`, { email, role, origin: window.location.origin });
  const credential = await startRegistration({ optionsJSON: options });
  const { data } = await api.post<RegistrationResult>(
    `${base}/register/finish`,
    { email, credential, origin: window.location.origin, inviteToken, companyInviteToken },
  );
  return keep(data);
}

/** One of the account's passkeys, as the profile lists them. */
export interface PasskeyInfo {
  id: string;
  label: string | null;
  origin: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export async function listPasskeys(): Promise<PasskeyInfo[]> {
  const { data } = await api.get<{ passkeys: PasskeyInfo[] }>('/users/me/passkeys');
  return data.passkeys;
}

/** Adds a passkey for this device to the signed-in account; the account's other passkeys stay. */
export async function addPasskey(email: string, label?: string): Promise<void> {
  const { data: options } = await api.post(`${base}/register/start`, { email, origin: window.location.origin });
  const credential = await startRegistration({ optionsJSON: options });
  await api.post(`${base}/register/finish`, { email, credential, origin: window.location.origin, label });
}

/** Removes one of the account's passkeys; the server refuses the last one (409). */
export async function removePasskey(id: string): Promise<void> {
  await api.delete(`/users/me/passkeys/${id}`);
}

/** Signs in with the passkey this browser holds for this site. */
export async function loginPasskey(email: string): Promise<SignedIn> {
  const { data: options } = await api.post(`${base}/login/start`, { email, origin: window.location.origin });
  const credential = await startAuthentication({ optionsJSON: options });
  const { data } = await api.post<SignedIn>(`${base}/login/finish`, { email, credential, origin: window.location.origin });
  return keep(data);
}

/** DEV ONLY: sign in by email without a passkey (the backend refuses it in production). */
export async function devLogin(email: string): Promise<SignedIn> {
  const { data } = await api.post<SignedIn>(`${base}/dev-login`, { email });
  return keep(data);
}

export async function requestRecoveryLink(email: string): Promise<void> {
  await api.post(`${base}/recovery/start`, { email });
}

interface RecoverySession extends SignedIn {
  /** End of the 48h pause on sending and cashing out money that follows an email recovery. */
  moneyHeldUntil: string;
}

export async function verifyRecoveryToken(token: string): Promise<RecoverySession> {
  const { data } = await api.post<RecoverySession>(`${base}/recovery/verify`, { token });
  return keep(data);
}

/** Signs out: ends the server session when it can, and always forgets the local one. */
export async function logout(): Promise<void> {
  try {
    await api.post(`${base}/logout`, {});
  } catch {
    // The server session expires on its own; signing out here must not depend on reaching it.
  }
  useAuthStore.getState().clearSession();
}
