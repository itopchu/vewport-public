import type {
  ApiErrorResponse,
  ApiResponse,
  ApiSuccessResponse,
  AuthSession,
  PaginatedResult,
  AgentRestorePlanReview,
  AgentPublicationDecisionState,
  AgentPublicationDecisionReceipt,
  DecideAgentPublicationRequest,
} from '@vewport/shared-types';
import { env } from './env';
import { useAuthStore } from '@/stores/authStore';

export interface ApiAuthContext {
  userId: string;
  organizationId: string;
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Bounded binary upload body. Never replayed by the authentication retry. */
  rawBody?: Blob;
  query?: Record<string, string | number | boolean | undefined | null>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Refuse an asynchronous continuation after an account/workspace switch. */
  expectedAuthContext?: ApiAuthContext;
  /** Skip Authorization / X-Org-Id injection (for unauth endpoints). */
  skipAuth?: boolean;
  /** Skip the 401 refresh-retry (used internally by the refresh call). */
  skipRefreshRetry?: boolean;
  /** Skip adding X-Org-Id even when the user is authenticated (for non-org routes). */
  skipOrgHeader?: boolean;
  /**
   * Override the active site for THIS request's `X-Site-Id` header (instead of
   * the auth store's `activeSiteId`). Used to read a specific site's data while
   * a different site is active — e.g. the screen-settings kiosk-app picker
   * fetching apps for the screen's OWN site, not the switcher's active site.
   */
  siteId?: string;
  /** Parse a 204 or empty response as null. */
  allowEmptyResponse?: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  /**
   * Parsed `Retry-After` header (seconds) when the server returned a 429.
   * `null` when absent or unparseable. Lets a caller honour the server's
   * back-off window (e.g. the upload tray re-queues throttled jobs) instead
   * of guessing.
   */
  readonly retryAfterSeconds: number | null;

  constructor(
    status: number,
    code: string,
    message: string,
    details: unknown,
    retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * Parse a `Retry-After` header value into whole seconds. The header may be
 * either a delta-seconds integer (`"30"`) or an HTTP-date; both are handled.
 * Returns `null` when the value is missing or cannot be interpreted.
 */
export function parseRetryAfterSeconds(value: string | null): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const asInt = Number(trimmed);
  if (Number.isFinite(asInt)) {
    return asInt >= 0 ? Math.ceil(asInt) : null;
  }
  const asDate = Date.parse(trimmed);
  if (Number.isNaN(asDate)) return null;
  const deltaMs = asDate - Date.now();
  return deltaMs > 0 ? Math.ceil(deltaMs / 1000) : 0;
}

function buildUrl(path: string, query?: ApiRequestOptions['query']): string {
  const base = env.apiBaseUrl;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${base}${normalizedPath}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

const ORG_HEADER_SKIP_PREFIXES = ['/auth/', '/users/me', '/health'];

function shouldSkipOrgHeader(path: string): boolean {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return ORG_HEADER_SKIP_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

let refreshInFlight: {
  userId: string | null;
  token: string;
  promise: Promise<string | null>;
} | null = null;

async function performRefresh(): Promise<string | null> {
  const { refreshToken, user } = useAuthStore.getState();
  if (!refreshToken) return null;
  const userId = user?.id ?? null;
  const stillCurrent = (): boolean => {
    const state = useAuthStore.getState();
    return state.refreshToken === refreshToken && (state.user?.id ?? null) === userId;
  };

  try {
    const response = await fetch(`${env.apiBaseUrl}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    if (!response.ok) {
      if (stillCurrent()) useAuthStore.getState().clear();
      return null;
    }
    const payload = (await response.json()) as ApiResponse<AuthSession>;
    if (!payload.success) {
      if (stillCurrent()) useAuthStore.getState().clear();
      return null;
    }
    if (!stillCurrent()) return null;
    if (userId !== null && payload.data.user?.id !== userId) {
      useAuthStore.getState().clear();
      return null;
    }
    useAuthStore.getState().setSession(payload.data);
    return payload.data.accessToken;
  } catch (error: unknown) {
    if (stillCurrent()) useAuthStore.getState().clear();
    return null;
  }
}

export function assertApiAuthContext(expected: ApiAuthContext | undefined): void {
  if (!expected) return;
  const state = useAuthStore.getState();
  if (!state.accessToken || state.user?.id !== expected.userId || state.activeOrgId !== expected.organizationId) {
    throw new ApiError(409, 'AUTH_CONTEXT_CHANGED', 'Account or workspace changed during the operation.', null);
  }
}

/**
 * If the cached access token is missing, expired, or within this many
 * milliseconds of expiry, the api-client will refresh it BEFORE issuing
 * the request. The fallback path is the 401-then-retry handler below; it
 * still works, but DevTools logs a 'Failed to load resource: 401' line on
 * the doomed first try that we cannot suppress from JS. Refreshing
 * pre-flight keeps the console clean across stale-session reloads.
 */
const PREEMPTIVE_REFRESH_THRESHOLD_MS = 30_000;

function shouldPreemptiveRefresh(
  accessToken: string | null,
  expiresAt: string | null,
): boolean {
  if (!accessToken) return true;
  if (!expiresAt) return false;
  const expMs = Date.parse(expiresAt);
  if (Number.isNaN(expMs)) return false;
  return expMs - Date.now() <= PREEMPTIVE_REFRESH_THRESHOLD_MS;
}

export function refreshAccessToken(): Promise<string | null> {
  const state = useAuthStore.getState();
  if (!state.refreshToken) return Promise.resolve(null);
  const userId = state.user?.id ?? null;
  if (!refreshInFlight || refreshInFlight.userId !== userId || refreshInFlight.token !== state.refreshToken) {
    const flight = {
      userId,
      token: state.refreshToken,
      promise: performRefresh().finally(() => {
        if (refreshInFlight === flight) refreshInFlight = null;
      }),
    };
    refreshInFlight = flight;
  }
  return refreshInFlight.promise;
}

/**
 * Hook invoked on any 403 whose body carries `code === 'PLAN_LIMIT_EXCEEDED'`.
 * Registered by the billing store so the UpgradePrompt modal can surface
 * quota failures globally. The hook must NOT swallow the error — callers
 * still get the thrown ApiError.
 */
let planLimitListener: ((payload: unknown) => void) | null = null;
export function setPlanLimitListener(fn: ((payload: unknown) => void) | null): void {
  planLimitListener = fn;
}

/**
 * Hook invoked on any 403 whose body carries `code === 'FREE_PERIOD_EXPIRED'`
 * (a FREE org whose 1-month free period has lapsed). Registered by the billing
 * store so the global upgrade WALL can surface the hard block on any blocked
 * mutation. Like {@link planLimitListener}, it must NOT swallow the error.
 */
let freePeriodExpiredListener: ((payload: unknown) => void) | null = null;
export function setFreePeriodExpiredListener(
  fn: ((payload: unknown) => void) | null,
): void {
  freePeriodExpiredListener = fn;
}

/**
 * Hook invoked on any 403 whose body carries `code === 'ORG_SUSPENDED'` —
 * the active org was suspended by platform moderation, so EVERY org-scoped
 * request (reads included) is blocked. Registered alongside the billing
 * listeners so the global suspension wall can surface the hard block.
 * Like {@link planLimitListener}, it must NOT swallow the error.
 */
let orgSuspendedListener: ((payload: unknown) => void) | null = null;
export function setOrgSuspendedListener(
  fn: ((payload: unknown) => void) | null,
): void {
  orgSuspendedListener = fn;
}

async function parseResponse<T>(response: Response, allowEmpty: boolean, expectedAuthContext?: ApiAuthContext): Promise<T | null> {
  assertApiAuthContext(expectedAuthContext);
  if (response.status === 204) {
    return null;
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    if (allowEmpty) return null;
    throw new ApiError(response.status, 'NON_JSON_RESPONSE', `Expected JSON, got ${contentType || 'unknown'}`, null);
  }
  const payload = (await response.json()) as ApiResponse<T>;
  assertApiAuthContext(expectedAuthContext);
  if (payload.success) {
    return payload.data;
  }
  const errorPayload = (payload as ApiErrorResponse).error;
  if (response.status === 403 && typeof errorPayload?.code === 'string') {
    if (errorPayload.code === 'PLAN_LIMIT_EXCEEDED' && planLimitListener) {
      try {
        planLimitListener(errorPayload);
      } catch {
        // Never let a listener mistake break the error path.
      }
    } else if (
      errorPayload.code === 'FREE_PERIOD_EXPIRED' &&
      freePeriodExpiredListener
    ) {
      try {
        freePeriodExpiredListener(errorPayload);
      } catch {
        // Never let a listener mistake break the error path.
      }
    } else if (errorPayload.code === 'ORG_SUSPENDED' && orgSuspendedListener) {
      try {
        orgSuspendedListener(errorPayload);
      } catch {
        // Never let a listener mistake break the error path.
      }
    }
  }
  throw new ApiError(response.status, errorPayload.code, errorPayload.message, errorPayload.details);
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T | null> {
  const startingAuth = useAuthStore.getState();
  const startingAuthState = { userId: startingAuth.user?.id ?? null, accessToken: startingAuth.accessToken, refreshToken: startingAuth.refreshToken };
  const {
    method = 'GET',
    body,
    rawBody,
    query,
    headers: extraHeaders,
    signal,
    skipAuth = false,
    skipRefreshRetry = false,
    skipOrgHeader,
    siteId: siteIdOverride,
    allowEmptyResponse = false,
    expectedAuthContext,
  } = options;

  assertApiAuthContext(expectedAuthContext);
  if (rawBody !== undefined && (body !== undefined || !skipRefreshRetry)) {
    throw new ApiError(400, 'INVALID_BINARY_REQUEST', 'Binary requests require a single body and explicit replay protection.', null);
  }

  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
  if (body !== undefined) {
    headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
  }

  if (!skipAuth) {
    const state = useAuthStore.getState();
    let { accessToken } = state;
    const { activeOrgId, activeSiteId, accessTokenExpiresAt, refreshToken } = state;

    if (
      !skipRefreshRetry &&
      refreshToken &&
      shouldPreemptiveRefresh(accessToken, accessTokenExpiresAt)
    ) {
      const refreshed = await refreshAccessToken();
      assertApiAuthContext(expectedAuthContext);
      if (refreshed) {
        accessToken = refreshed;
      }
    }

    if (accessToken) {
      headers['Authorization'] = `Bearer ${accessToken}`;
    }
    const omitOrg = skipOrgHeader ?? shouldSkipOrgHeader(path);
    if (!omitOrg && activeOrgId) {
      headers['X-Org-Id'] = activeOrgId;
    }
    // Site (location) scoping rides the same non-tenant skip list as the org
    // header: omitted on /auth/, /users/me, /health. Site-scoped feature
    // routes (kiosk, screens) read the active site from this header. A
    // per-request `siteId` override wins over the store's active site.
    const effectiveSiteId = siteIdOverride ?? activeSiteId;
    if (!omitOrg && effectiveSiteId) {
      headers['X-Site-Id'] = effectiveSiteId;
    }
  }

  const url = buildUrl(path, query);
  const init: RequestInit = {
    method,
    headers,
    signal,
    body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined),
    credentials: 'omit',
  };

  assertApiAuthContext(expectedAuthContext);
  const response = await fetch(url, init);
  assertApiAuthContext(expectedAuthContext);

  if (response.status === 401 && !skipAuth && !skipRefreshRetry) {
    const newAccess = await refreshAccessToken();
    assertApiAuthContext(expectedAuthContext);
    if (newAccess) {
      const retryHeaders = { ...headers, Authorization: `Bearer ${newAccess}` };
      const retryResponse = await fetch(url, { ...init, headers: retryHeaders });
      assertApiAuthContext(expectedAuthContext);
      return parseResponse<T>(retryResponse, allowEmptyResponse, expectedAuthContext);
    }
    const current = useAuthStore.getState();
    const sameSession = (current.user?.id ?? null) === startingAuthState.userId
      && current.accessToken === startingAuthState.accessToken && current.refreshToken === startingAuthState.refreshToken;
    const signedOut = !current.user && !current.accessToken && !current.refreshToken;
    if (!sameSession && !signedOut) {
      throw new ApiError(409, 'AUTH_CONTEXT_CHANGED', 'Account or workspace changed during the operation.', null);
    }
    if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
      const redirect = window.location.pathname + window.location.search;
      window.location.href = `/login?redirect=${encodeURIComponent(redirect)}`;
    }
  }

  return parseResponse<T>(response, allowEmptyResponse, expectedAuthContext);
}

export async function apiGet<T>(path: string, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<T> {
  const result = await apiRequest<T>(path, { ...options, method: 'GET' });
  if (result === null) {
    throw new ApiError(500, 'EMPTY_RESPONSE', 'Expected response body but got none.', null);
  }
  return result;
}

/** Send one caller-owned chunk once; a lost response must be reconciled by status. */
export async function apiPatchBytes<T>(path: string, bytes: Blob, options: Pick<ApiRequestOptions, 'signal' | 'expectedAuthContext'>): Promise<T> {
  const result = await apiRequest<T>(path, { ...options, method: 'PATCH', rawBody: bytes,
    headers: { 'Content-Type': 'application/octet-stream' }, skipRefreshRetry: true });
  if (result === null) throw new ApiError(502, 'EMPTY_RESPONSE', 'Upload acknowledgement was missing.', null);
  return result;
}

/**
 * Like {@link apiGet}, but for endpoints that return a paginated
 * envelope `{ success, data: T[], meta }` with a TOP-LEVEL `meta`
 * field. The shared {@link parseResponse} helper drops `meta` because
 * it normalises every response down to `data`; this variant re-parses
 * the body itself so callers get the pagination metadata back.
 *
 * Honours the same auth + org-header + 401-refresh-retry semantics as
 * {@link apiRequest} by delegating header construction and the retry
 * loop to it (via a no-op parse), then issuing a parallel fetch whose
 * full body we parse here. To avoid a second network round-trip we
 * instead inline the request and reuse {@link refreshAccessToken}.
 */
export async function apiGetPaginated<T>(
  path: string,
  options?: Omit<ApiRequestOptions, 'method' | 'body'>,
): Promise<PaginatedResult<T>> {
  const { query, headers: extraHeaders, signal, expectedAuthContext } = options ?? {};
  assertApiAuthContext(expectedAuthContext);

  const buildHeaders = (token: string | null): Record<string, string> => {
    assertApiAuthContext(expectedAuthContext);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(extraHeaders ?? {}),
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const { activeOrgId, activeSiteId } = useAuthStore.getState();
    const omitOrg = shouldSkipOrgHeader(path);
    if (activeOrgId && !omitOrg) {
      headers['X-Org-Id'] = activeOrgId;
    }
    // Mirror the org header's tenant scoping for the active site.
    if (activeSiteId && !omitOrg) {
      headers['X-Site-Id'] = activeSiteId;
    }
    return headers;
  };

  const url = buildUrl(path, query);

  // Preemptive refresh, mirroring apiRequest.
  const state = useAuthStore.getState();
  let { accessToken } = state;
  const { accessTokenExpiresAt, refreshToken } = state;
  if (
    refreshToken &&
    shouldPreemptiveRefresh(accessToken, accessTokenExpiresAt)
  ) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      accessToken = refreshed;
    }
  }

  let response = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(accessToken),
    signal,
    credentials: 'omit',
  });
  assertApiAuthContext(expectedAuthContext);

  if (response.status === 401) {
    const refreshed = await refreshAccessToken();
    assertApiAuthContext(expectedAuthContext);
    if (refreshed) {
      response = await fetch(url, {
        method: 'GET',
        headers: buildHeaders(refreshed),
        signal,
        credentials: 'omit',
      });
      assertApiAuthContext(expectedAuthContext);
    }
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new ApiError(
      response.status,
      'NON_JSON_RESPONSE',
      `Expected JSON, got ${contentType || 'unknown'}`,
      null,
    );
  }

  const payload = (await response.json()) as
    | (ApiResponse<T[]> & { meta?: PaginatedResult<T>['meta'] });
  assertApiAuthContext(expectedAuthContext);

  if (payload.success) {
    if (!payload.meta) {
      throw new ApiError(
        response.status,
        'MISSING_META',
        'Paginated response missing meta envelope.',
        null,
      );
    }
    return { data: payload.data, meta: payload.meta };
  }

  const errorPayload = (payload as ApiErrorResponse).error;
  throw new ApiError(
    response.status,
    errorPayload.code,
    errorPayload.message,
    errorPayload.details,
  );
}

export async function apiPost<T>(path: string, body: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<T> {
  const result = await apiRequest<T>(path, { ...options, method: 'POST', body });
  if (result === null) {
    throw new ApiError(500, 'EMPTY_RESPONSE', 'Expected response body but got none.', null);
  }
  return result;
}

export async function apiPostVoid(path: string, body: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<void> {
  await apiRequest<unknown>(path, { ...options, method: 'POST', body, allowEmptyResponse: true });
}

export async function apiPatch<T>(path: string, body: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<T> {
  const result = await apiRequest<T>(path, { ...options, method: 'PATCH', body });
  if (result === null) {
    throw new ApiError(500, 'EMPTY_RESPONSE', 'Expected response body but got none.', null);
  }
  return result;
}

export async function apiPut<T>(path: string, body: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<T> {
  const result = await apiRequest<T>(path, { ...options, method: 'PUT', body });
  if (result === null) {
    throw new ApiError(500, 'EMPTY_RESPONSE', 'Expected response body but got none.', null);
  }
  return result;
}

export async function apiDelete(path: string, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<void> {
  await apiRequest<unknown>(path, { ...options, method: 'DELETE', allowEmptyResponse: true });
}

export type { ApiSuccessResponse };

export function getRestoreReview(id: string, expectedAuthContext: ApiAuthContext): Promise<AgentRestorePlanReview> {
  return apiGet<AgentRestorePlanReview>(`/agent/restore-reviews/${encodeURIComponent(id)}`, { expectedAuthContext });
}

export function getRestoreDecision(id: string, expectedAuthContext: ApiAuthContext): Promise<AgentPublicationDecisionState> {
  return apiGet<AgentPublicationDecisionState>(`/agent/restore-reviews/${encodeURIComponent(id)}/decision`, { expectedAuthContext });
}

export function decideRestore(id: string, input: DecideAgentPublicationRequest, expectedAuthContext: ApiAuthContext): Promise<AgentPublicationDecisionReceipt> {
  return apiPost<AgentPublicationDecisionReceipt>(`/agent/restore-reviews/${encodeURIComponent(id)}/decision`, input, { expectedAuthContext });
}
