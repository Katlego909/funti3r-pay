/** Relying-party and challenge settings for the passkey (WebAuthn) flows. */
import { rpOrigins } from './lib/authPolicy.js';

export const RP_NAME = process.env.RP_NAME || 'Funti3r-Pay';

export const RP_ID = process.env.RP_ID || 'localhost';

/** Where passkeys may be created and used: the dashboard and the admin console (see lib/authPolicy.ts). */
export const RP_ORIGINS = rpOrigins();

export const CHALLENGE_TTL_SEC = 600; // 10 minutes

export const LOGIN_SESSION_EXPIRED = 'Authentication session expired. Please start again.';
