import type {
  AuthOrganization,
  AuthSession,
  AuthUser,
  LoginResult,
  TotpEnrollment,
} from '@vewport/shared-types';
import { apiPost, apiGet, apiPostVoid, apiRequest } from './api-client';

export interface LoginPayload {
  email: string;
  password: string;
}

/** First-touch attribution forwarded from the marketing site (vewport.com). */
export interface RegisterAttribution {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  referrer?: string;
  landingPath?: string;
  gclid?: string;
  fbclid?: string;
}

export interface RegisterPayload {
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
  orgName?: string;
  /** Channel attribution read from the shared `.vewport.com` cookie at signup. */
  attribution?: RegisterAttribution;
  /** Opt-in to product/marketing email (unchecked by default). */
  marketingConsent?: boolean;
  /** Referral code, if the signup arrived via a referral link. */
  referralCode?: string;
}

export interface ForgotPasswordPayload {
  email: string;
}

export interface ResetPasswordPayload {
  email: string;
  token: string;
  newPassword: string;
}

export interface AcceptInvitePayload {
  token: string;
  password: string;
  firstName: string;
  lastName: string;
}

export interface VerifyEmailPayload {
  token: string;
}

/**
 * Returns either a full session or, when the account has 2FA active, a
 * `TotpChallenge` ({ totpRequired:true, challengeToken }). Callers must
 * branch with `isTotpChallenge` and route to the 2FA step.
 */
export function login(payload: LoginPayload): Promise<LoginResult> {
  return apiPost<LoginResult>('/auth/login', payload, { skipAuth: true });
}

export interface TotpVerifyPayload {
  challengeToken: string;
  code: string;
}
export interface TotpRecoveryPayload {
  challengeToken: string;
  recoveryCode: string;
}

export function verifyTotp(payload: TotpVerifyPayload): Promise<AuthSession> {
  return apiPost<AuthSession>('/auth/2fa/verify', payload, { skipAuth: true });
}

export function recoverTotp(payload: TotpRecoveryPayload): Promise<AuthSession> {
  return apiPost<AuthSession>('/auth/2fa/recovery', payload, { skipAuth: true });
}

/** Start enrollment — secret + otpauth URI + one-time recovery codes (shown once). */
export function enrollTotp(): Promise<TotpEnrollment> {
  return apiPost<TotpEnrollment>('/auth/2fa/enroll', {});
}

export function activateTotp(code: string): Promise<{ activated: true }> {
  return apiPost<{ activated: true }>('/auth/2fa/activate', { code });
}

export async function disableTotp(password: string): Promise<{ disabled: true }> {
  const r = await apiRequest<{ disabled: true }>('/auth/2fa', {
    method: 'DELETE',
    body: { password },
  });
  return r ?? { disabled: true };
}

/** Issue a fresh set of one-time recovery codes (invalidates the old set). */
export function regenerateRecoveryCodes(): Promise<{ recoveryCodes: string[] }> {
  return apiPost<{ recoveryCodes: string[] }>('/auth/2fa/recovery-codes', {});
}

export function register(payload: RegisterPayload): Promise<AuthSession> {
  return apiPost<AuthSession>('/auth/register', payload, { skipAuth: true });
}

export function forgotPassword(payload: ForgotPasswordPayload): Promise<{ accepted: true }> {
  return apiPost<{ accepted: true }>('/auth/forgot-password', payload, { skipAuth: true });
}

export function resetPassword(payload: ResetPasswordPayload): Promise<{ reset: true }> {
  return apiPost<{ reset: true }>('/auth/reset-password', payload, { skipAuth: true });
}

export function acceptInvite(payload: AcceptInvitePayload): Promise<AuthSession> {
  return apiPost<AuthSession>('/auth/accept-invite', payload, { skipAuth: true });
}

export function verifyEmail(payload: VerifyEmailPayload): Promise<{ emailVerified: true }> {
  return apiPost<{ emailVerified: true }>('/auth/verify-email', payload, { skipAuth: true });
}

export function getMe(): Promise<{ user: AuthUser; organizations: AuthOrganization[] }> {
  return apiGet<{ user: AuthUser; organizations: AuthOrganization[] }>('/auth/me');
}

export async function logout(refreshToken: string): Promise<void> {
  try {
    await apiPostVoid('/auth/logout', { refreshToken }, { skipAuth: true });
  } catch {
    // Best effort; ignore network / server errors per Task 1.11 plan.
  }
}

/**
 * Federated SSO providers exposed by the api. Booleans reflect whether
 * the matching env vars are set on the api side. The login page calls
 * this on mount and only renders the buttons whose providers are
 * actually configured — avoids dead "Sign in with X" buttons in SaaS
 * deployments that don't wire that provider up. Keys are optional so
 * a future api revision adding a provider doesn't break older clients.
 */
export interface AuthProviders {
  local: true;
  google?: boolean;
  apple?: boolean;
  github?: boolean;
  microsoft?: boolean;
  odoo?: boolean;
}

export function getAuthProviders(): Promise<AuthProviders> {
  return apiGet<AuthProviders>('/auth/providers', { skipAuth: true });
}
