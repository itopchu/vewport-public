/**
 * Typed client for the platform-admin auth surface (`/v1/admin/auth/*`).
 *
 * The admin identity is fully separate from the tenant one (see
 * {@link useAdminAuthStore}): these requests carry the ADMIN access token, not
 * the tenant token, and never send `X-Org-Id`. The Bearer-authenticated calls
 * read the token from the admin store and transparently refresh it on a 401
 * (mirroring the tenant {@link apiRequest} retry loop), so a console that has
 * been idle past the access-token lifetime recovers without bouncing the user.
 *
 * Error handling matches `lib/api-client.ts`: a failed response throws an
 * {@link ApiError} carrying the server's `{ code, message, details }`.
 */

import type {
  AdminAccountSummary,
  AdminAuthUser,
  AdminLoginResult,
  AdminSession,
  AdminTotpEnrollment,
  ApiErrorResponse,
  ApiResponse,
} from '@vewport/shared-types';
import { ApiError } from './api-client';
import { useAdminAuthStore } from '@/stores/adminAuthStore';

interface AdminRequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  /** Bearer the admin access token. Omit for the pre-session auth endpoints. */
  authed?: boolean;
  /** Skip the 401 refresh-retry (used by the refresh call itself). */
  skipRefreshRetry?: boolean;
  /** Parse a 204 / empty response as null instead of throwing. */
  allowEmptyResponse?: boolean;
}

/**
 * SAME-ORIGIN admin-auth gateway base. Like the rest of the admin API, the auth
 * surface (login / refresh / 2fa) is reached through the admin.vewport.com
 * gateway (`/admin/gw/*`), never the public api host — so admin login does not
 * exist on api.vewport.com. Relative ⇒ same-origin on whatever host the console
 * runs on.
 */
function adminUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `/admin/gw${normalized}`;
}

async function parseAdminResponse<T>(
  response: Response,
  allowEmpty: boolean,
): Promise<T | null> {
  if (response.status === 204) {
    return null;
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    if (allowEmpty) return null;
    throw new ApiError(
      response.status,
      'NON_JSON_RESPONSE',
      `Expected JSON, got ${contentType || 'unknown'}`,
      null,
    );
  }
  const payload = (await response.json()) as ApiResponse<T>;
  if (payload.success) {
    return payload.data;
  }
  const errorPayload = (payload as ApiErrorResponse).error;
  throw new ApiError(
    response.status,
    errorPayload.code,
    errorPayload.message,
    errorPayload.details,
  );
}

let refreshInFlight: Promise<string | null> | null = null;

/**
 * Mint a fresh admin access token from the stored refresh token, writing the
 * new session back into the admin store. On any failure the admin session is
 * cleared so the gate redirects to the admin login. De-duped so concurrent
 * 401s share one refresh round-trip.
 */
async function performAdminRefresh(): Promise<string | null> {
  const { refreshToken } = useAdminAuthStore.getState();
  if (!refreshToken) return null;
  try {
    const response = await fetch(adminUrl('/admin/auth/refresh'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
      credentials: 'omit',
    });
    if (!response.ok) {
      useAdminAuthStore.getState().clear();
      return null;
    }
    const payload = (await response.json()) as ApiResponse<AdminSession>;
    if (!payload.success) {
      useAdminAuthStore.getState().clear();
      return null;
    }
    useAdminAuthStore.getState().setSession(payload.data);
    return payload.data.accessToken;
  } catch {
    useAdminAuthStore.getState().clear();
    return null;
  }
}

function refreshAdminAccessToken(): Promise<string | null> {
  if (!refreshInFlight) {
    refreshInFlight = performAdminRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function adminRequest<T>(
  path: string,
  options: AdminRequestOptions = {},
): Promise<T | null> {
  const {
    method = 'GET',
    body,
    authed = false,
    skipRefreshRetry = false,
    allowEmptyResponse = false,
  } = options;

  const buildHeaders = (token: string | null): Record<string, string> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (authed && token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  };

  const url = adminUrl(path);
  const init: RequestInit = {
    method,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'omit',
  };

  const token = authed ? useAdminAuthStore.getState().accessToken : null;
  const response = await fetch(url, { ...init, headers: buildHeaders(token) });

  if (authed && response.status === 401 && !skipRefreshRetry) {
    const refreshed = await refreshAdminAccessToken();
    if (refreshed) {
      const retry = await fetch(url, { ...init, headers: buildHeaders(refreshed) });
      return parseAdminResponse<T>(retry, allowEmptyResponse);
    }
  }

  return parseAdminResponse<T>(response, allowEmptyResponse);
}

async function adminGet<T>(path: string): Promise<T> {
  const result = await adminRequest<T>(path, { method: 'GET', authed: true });
  if (result === null) {
    throw new ApiError(500, 'EMPTY_RESPONSE', 'Expected response body but got none.', null);
  }
  return result;
}

async function adminPost<T>(
  path: string,
  body: unknown,
  authed: boolean,
): Promise<T> {
  const result = await adminRequest<T>(path, { method: 'POST', body, authed });
  if (result === null) {
    throw new ApiError(500, 'EMPTY_RESPONSE', 'Expected response body but got none.', null);
  }
  return result;
}

// ============================================================
// Unauthenticated auth endpoints (no Bearer; pre-session)
// ============================================================

export interface AdminLoginPayload {
  email: string;
  password: string;
}

/**
 * Sign in with admin email + password. Returns either a full
 * {@link AdminSession} or, when TOTP is armed, an `AdminTotpChallenge`
 * (branch with `isAdminTotpChallenge`). A 503 here means admin auth is not
 * configured on this deployment.
 */
export function adminLogin(payload: AdminLoginPayload): Promise<AdminLoginResult> {
  return adminPost<AdminLoginResult>('/admin/auth/login', payload, false);
}

export interface AdminTotpVerifyPayload {
  challengeToken: string;
  code: string;
}

export interface AdminTotpRecoveryPayload {
  challengeToken: string;
  recoveryCode: string;
}

/** Complete a TOTP challenge with a 6-digit authenticator code. */
export function adminVerifyTotp(
  payload: AdminTotpVerifyPayload,
): Promise<AdminSession> {
  return adminPost<AdminSession>('/admin/auth/2fa/verify', payload, false);
}

/** Complete a TOTP challenge with a one-time recovery code. */
export function adminVerifyRecovery(
  payload: AdminTotpRecoveryPayload,
): Promise<AdminSession> {
  return adminPost<AdminSession>('/admin/auth/2fa/recovery', payload, false);
}

/** Exchange a refresh token for a fresh admin session. */
export function adminRefresh(refreshToken: string): Promise<AdminSession> {
  return adminPost<AdminSession>('/admin/auth/refresh', { refreshToken }, false);
}

/** Revoke the refresh token server-side. Best-effort; swallows transport errors. */
export async function adminLogout(refreshToken: string): Promise<void> {
  try {
    await adminRequest<unknown>('/admin/auth/logout', {
      method: 'POST',
      body: { refreshToken },
      authed: false,
      allowEmptyResponse: true,
    });
  } catch {
    // Best effort — clearing the local session is what actually signs out.
  }
}

// ============================================================
// Bearer-authenticated auth endpoints
// ============================================================

/** The current admin profile (re-read after TOTP activation to refresh flags). */
export function adminMe(): Promise<AdminAuthUser> {
  return adminGet<AdminAuthUser>('/admin/auth/me');
}

/** Start TOTP enrollment — secret + otpauth URI + one-time recovery codes. */
export function adminEnrollTotp(): Promise<AdminTotpEnrollment> {
  return adminPost<AdminTotpEnrollment>('/admin/auth/2fa/enroll', {}, true);
}

/**
 * Activate TOTP by confirming a 6-digit code from the enrolled secret. Returns
 * a fresh FULL admin session (the pre-TOTP token was a restricted enroll-scope
 * token that the API rejects on privileged routes); the caller stores it.
 */
export function adminActivateTotp(code: string): Promise<AdminSession> {
  return adminPost<AdminSession>('/admin/auth/2fa/activate', { code }, true);
}

// ============================================================
// Admin-account management (platform staff directory)
// ============================================================

export interface CreateAdminAccountPayload {
  email: string;
  displayName: string;
  password: string;
}

/** List all platform-admin accounts. */
export function listAdminAccounts(): Promise<AdminAccountSummary[]> {
  return adminGet<AdminAccountSummary[]>('/admin/auth/accounts');
}

/** Create a new platform-admin account (409 on duplicate email). */
export function createAdminAccount(
  payload: CreateAdminAccountPayload,
): Promise<AdminAccountSummary> {
  return adminPost<AdminAccountSummary>('/admin/auth/accounts', payload, true);
}

/** Disable an admin account (blocks sign-in until re-enabled). */
export function disableAdminAccount(id: string): Promise<AdminAccountSummary> {
  return adminPost<AdminAccountSummary>(`/admin/auth/accounts/${id}/disable`, {}, true);
}

/** Re-enable a previously disabled admin account. */
export function enableAdminAccount(id: string): Promise<AdminAccountSummary> {
  return adminPost<AdminAccountSummary>(`/admin/auth/accounts/${id}/enable`, {}, true);
}
