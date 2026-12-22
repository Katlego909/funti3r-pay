/**
 * What every Funti3rPay web app shares to talk to the platform: the API client (token, single-flight refresh), the
 * signed-in session, sign-in and sign-out, and turning a failed call into a message.
 */
export { api } from './client.js';
export { apiErrorKind, apiErrorMessage, apiErrorStatus, type ApiErrorKind } from './errors.js';
export { useLoad, type Loaded } from './useLoad.js';
export { shownKyc, shownKycAll } from './kyc.js';
export { useAuthStore, userFromToken } from './authStore.js';
export {
  addPasskey,
  devLogin,
  listPasskeys,
  loginPasskey,
  logout,
  registerPasskey,
  removePasskey,
  requestRecoveryLink,
  verifyRecoveryToken,
  type PasskeyInfo,
  type SignedIn,
} from './auth.js';
