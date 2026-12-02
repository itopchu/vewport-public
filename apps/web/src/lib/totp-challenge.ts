/**
 * The short-lived 2FA challenge token (returned by POST /auth/login when
 * the account has TOTP active) is parked in sessionStorage between the
 * login page and the /2fa-verify page rather than the URL — it's a
 * signed credential and shouldn't land in history/referrer. It expires
 * server-side in 5 minutes regardless.
 */
export const TOTP_CHALLENGE_STORAGE_KEY = 'sc.totp.challenge';

export function readTotpChallenge(): string | null {
  if (typeof window === 'undefined') return null;
  return window.sessionStorage.getItem(TOTP_CHALLENGE_STORAGE_KEY);
}

export function clearTotpChallenge(): void {
  if (typeof window === 'undefined') return;
  window.sessionStorage.removeItem(TOTP_CHALLENGE_STORAGE_KEY);
}
