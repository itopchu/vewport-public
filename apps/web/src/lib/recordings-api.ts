import type {
  AbortMultipartRecordingDto,
  ApiErrorResponse,
  ApiResponse,
  ApiSuccessResponse,
  CompleteMultipartRecordingDto,
  CreatePendingPreviewRecordingDto,
  CreatePendingPreviewRecordingResponse,
  CreateShareTokenDto,
  CreateShareTokenResponse,
  FailPreviewRecordingDto,
  FinalizePreviewRecordingDto,
  InitMultipartRecordingDto,
  InitMultipartRecordingResponse,
  PaginatedResult,
  PreviewRecording,
  PreviewRecordingPlaybackUrl,
  PublicSharedRecording,
  RecordingShareToken,
} from '@vewport/shared-types';
import {
  ApiError,
  apiDelete,
  apiGet,
  apiPost,
  apiPostVoid,
  apiRequest,
  refreshAccessToken,
  type ApiRequestOptions,
} from './api-client';
import { env } from './env';
import { useAuthStore } from '@/stores/authStore';

/**
 * Session 7.4 Track A — typed wrappers for the live-preview recordings
 * REST surface (`/v1/preview-recordings/*`, see Spec Section 18 — Live
 * Preview Recordings, and Session 7.3 Track A for the api foundation).
 *
 * The contract is mirrored 1:1 from the api controller in
 * `apps/api/src/modules/preview-recordings/preview-recordings.controller.ts`:
 *
 *   POST   /preview-recordings                   → createPendingRecording
 *   POST   /preview-recordings/:id/finalize      → finalizeRecording
 *   POST   /preview-recordings/:id/fail          → failRecording
 *   GET    /preview-recordings                   → listRecordings
 *   GET    /preview-recordings/:id               → getRecording
 *   GET    /preview-recordings/:id/playback-url  → getRecordingPlaybackUrl
 *   DELETE /preview-recordings/:id               → deleteRecording
 *
 * Plus a transport-only helper that PUTs the recorded blob to the
 * presigned S3/MinIO URL the api hands back from `createPendingRecording`:
 *
 *   uploadRecordingBlob(presignedUrl, blob, onProgress)
 *
 * The PUT path uses XMLHttpRequest because `fetch` lacks upload-progress
 * events; the rest of the surface is plain `apiGet` / `apiPost` /
 * `apiDelete` since those endpoints are small JSON round-trips.
 */

const BASE = '/preview-recordings';

/** POST `/v1/preview-recordings` — authorize a captured exact-size Blob and create its pending row. */
export async function createPendingRecording(
  dto: CreatePendingPreviewRecordingDto,
  options?: Pick<ApiRequestOptions, 'expectedAuthContext'>,
): Promise<CreatePendingPreviewRecordingResponse> {
  return apiPost<CreatePendingPreviewRecordingResponse>(BASE, dto, options);
}

/**
 * Session 8.1 Track B — chunked / resumable upload init.
 *
 * `POST /v1/preview-recordings/multipart-init` → server inserts a
 * `pending_upload` row, asks S3 to start a multipart upload, and signs
 * one PUT URL per part. Caller iterates `partUrls`, captures each
 * part's `ETag`, and finalises with `completeMultipartRecording`.
 */
export async function initMultipartRecording(
  dto: InitMultipartRecordingDto,
  options?: Pick<ApiRequestOptions, 'expectedAuthContext'>,
): Promise<InitMultipartRecordingResponse> {
  return apiPost<InitMultipartRecordingResponse>(BASE + '/multipart-init', dto, options);
}

/**
 * Session 8.1 Track B — chunked upload completion.
 *
 * `POST /v1/preview-recordings/:id/multipart-complete` — server calls
 * S3 `CompleteMultipartUpload`, transitions the row from
 * `pending_upload` → `processing`, and enqueues post-processing jobs.
 * Returns the updated `PreviewRecording` row.
 */
export async function completeMultipartRecording(
  recordingId: string,
  dto: CompleteMultipartRecordingDto,
  options?: Pick<ApiRequestOptions, 'expectedAuthContext'>,
): Promise<PreviewRecording> {
  return apiPost<PreviewRecording>(
    BASE + '/' + recordingId + '/multipart-complete',
    dto,
    options,
  );
}

/**
 * Session 8.1 Track B — chunked upload abort.
 *
 * `POST /v1/preview-recordings/:id/multipart-abort` — server releases
 * S3 parts + deletes the row. Idempotent against stale upload ids.
 * Returns void (204).
 */
export async function abortMultipartRecording(
  recordingId: string,
  dto: AbortMultipartRecordingDto,
  options?: Pick<ApiRequestOptions, 'expectedAuthContext'>,
): Promise<void> {
  await apiPostVoid(BASE + '/' + recordingId + '/multipart-abort', dto, options);
}

/**
 * POST `/v1/preview-recordings/:id/finalize` — flips the row to `ready`
 * and stamps the authoritative size / duration / mime reported by the
 * browser at stop time. Throws `ApiError` if the row is already in a
 * terminal state or the org no longer owns it.
 */
export async function finalizeRecording(
  id: string,
  dto: FinalizePreviewRecordingDto,
  options?: Pick<ApiRequestOptions, 'expectedAuthContext'>,
): Promise<PreviewRecording> {
  return apiPost<PreviewRecording>(BASE + '/' + id + '/finalize', dto, options);
}

/**
 * POST `/v1/preview-recordings/:id/fail` — surfaces a client-side
 * upload error to the api so the row goes to `failed` and frees the
 * storage key for the retention sweep. Returns 204 (no body).
 */
export async function failRecording(
  id: string,
  dto: FailPreviewRecordingDto,
  options?: Pick<ApiRequestOptions, 'expectedAuthContext'>,
): Promise<void> {
  await apiPostVoid(BASE + '/' + id + '/fail', dto, options);
}

/**
 * GET `/v1/preview-recordings?page=&pageSize=` — list recordings the
 * active org owns, ordered newest-first by the api.
 *
 * The api emits the envelope `{ success: true, data: PreviewRecording[],
 * meta: PaginationMeta }` (top-level meta, NOT nested inside `data`).
 * The shared `parseResponse` helper strips `meta` because it normalises
 * to `success.data` only — so we hit `fetch` directly here, while still
 * honouring the same auth + org-header + 401-refresh-retry semantics
 * as `apiRequest`.
 */
export async function listRecordings(query: {
  page: number;
  pageSize: number;
}): Promise<PaginatedResult<PreviewRecording>> {
  const url = buildListUrl(query);
  const init = (token: string, orgId: string | null): RequestInit => ({
    method: 'GET',
    headers: buildAuthHeaders(token, orgId),
    credentials: 'omit',
  });

  const { accessToken, activeOrgId } = useAuthStore.getState();
  if (!accessToken) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'No access token available.', null);
  }

  let response = await fetch(url, init(accessToken, activeOrgId));
  if (response.status === 401) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      const { activeOrgId: retryOrgId } = useAuthStore.getState();
      response = await fetch(url, init(refreshed, retryOrgId));
    }
  }

  return parsePaginatedResponse<PreviewRecording>(response);
}

/** GET `/v1/preview-recordings/:id` — single recording row. */
export async function getRecording(id: string): Promise<PreviewRecording> {
  return apiGet<PreviewRecording>(BASE + '/' + id);
}

/**
 * GET `/v1/preview-recordings/:id/playback-url` — presigned GET URL
 * the recordings list/detail uses to power `<video src=...>`. The api
 * scopes the URL to a short TTL; callers should treat `expiresAt` as
 * authoritative and refresh on expiry.
 */
export async function getRecordingPlaybackUrl(
  id: string,
): Promise<PreviewRecordingPlaybackUrl> {
  return apiGet<PreviewRecordingPlaybackUrl>(BASE + '/' + id + '/playback-url');
}

/**
 * GET `/v1/preview-recordings/:id/thumbnail-url` — presigned GET URL
 * for the first-frame JPEG thumbnail the post-finalize worker extracts.
 * Resolves to `null` when the recording does not yet have a thumbnail
 * (the worker hasn't run, ffmpeg failed, or the row predates Session 8.0
 * Track A). Callers fall back to a generic `<Video />` icon when null.
 *
 * Mirrors `getRecordingPlaybackUrl` shape; the same TTL applies on the
 * api side, so a 1h TanStack `staleTime` is the natural cache window.
 *
 * NOTE: this uses `apiRequest` rather than `apiGet` because the api may
 * legitimately return `{ success: true, data: null }` on a 200 — `apiGet`
 * treats a null payload as an EMPTY_RESPONSE error, which would mask a
 * normal "not extracted yet" state.
 */
export async function getRecordingThumbnailUrl(
  id: string,
): Promise<PreviewRecordingPlaybackUrl | null> {
  return apiRequest<PreviewRecordingPlaybackUrl | null>(
    BASE + '/' + id + '/thumbnail-url',
    { method: 'GET' },
  ) as Promise<PreviewRecordingPlaybackUrl | null>;
}

/**
 * Session 8.1 Track A — fetch the redirected URL for the HLS
 * `master.m3u8` of a recording. The api responds with a 302 to a
 * 1h-presigned S3 URL when `transcode_status === 'succeeded'`; we
 * follow the redirect and resolve to the final URL hls.js / Safari
 * can load directly.
 *
 * Throws `ApiError` with `code: 'TRANSCODE_NOT_READY'` when the api
 * returns 409 (transcode pending / processing / failed / NULL). The
 * caller (the recordings detail page) treats this as "fall back to
 * the raw webm playback URL" — the recording is still viewable.
 *
 * Implemented with a hand-rolled `fetch` because:
 *   - the response is NOT a JSON envelope (`apiRequest` would reject
 *     with NON_JSON_RESPONSE on the m3u8 body),
 *   - we want the redirected URL surfaced so hls.js / Safari can
 *     load it directly without a second round-trip.
 */
export async function getRecordingManifestUrl(id: string): Promise<string> {
  const url = env.apiBaseUrl + BASE + '/' + id + '/manifest.m3u8';
  const { accessToken, activeOrgId } = useAuthStore.getState();
  if (!accessToken) {
    throw new ApiError(
      401,
      'UNAUTHENTICATED',
      'No access token available.',
      null,
    );
  }
  const buildHeaders = (
    token: string,
    orgId: string | null,
  ): Record<string, string> => {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.apple.mpegurl, application/json',
      Authorization: 'Bearer ' + token,
    };
    if (orgId) headers['X-Org-Id'] = orgId;
    return headers;
  };
  let response = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(accessToken, activeOrgId),
    credentials: 'omit',
    redirect: 'follow',
  });
  if (response.status === 401) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      const { activeOrgId: retryOrgId } = useAuthStore.getState();
      response = await fetch(url, {
        method: 'GET',
        headers: buildHeaders(refreshed, retryOrgId),
        credentials: 'omit',
        redirect: 'follow',
      });
    }
  }
  if (response.ok) {
    // After `redirect: 'follow'`, `response.url` is the final URL the
    // browser landed on — the presigned S3 GET. Some mock fetchers
    // expose the redirected URL via a `Location` header instead;
    // fall back to that when present.
    if (response.url && response.url !== url) {
      return response.url;
    }
    const location = response.headers.get('Location');
    if (location) {
      return location;
    }
    throw new ApiError(
      response.status,
      'MISSING_REDIRECT_TARGET',
      'Manifest endpoint returned 2xx without a redirect target.',
      null,
    );
  }
  // Error path — surface the JSON envelope when present.
  const contentType = response.headers.get('content-type') ?? '';
  let code = 'MANIFEST_FETCH_FAILED';
  let message =
    'Manifest endpoint returned ' +
    String(response.status) +
    ' ' +
    response.statusText;
  let details: unknown = null;
  if (contentType.includes('application/json')) {
    try {
      const body = (await response.json()) as
        | {
            success: false;
            error: { code: string; message: string; details?: unknown };
          }
        | { code?: string; message?: string };
      if ('error' in body && body.error) {
        code = body.error.code ?? code;
        message = body.error.message ?? message;
        details = body.error.details ?? null;
      } else if ('code' in body && typeof body.code === 'string') {
        code = body.code;
        if (typeof body.message === 'string') message = body.message;
      }
    } catch {
      /* fall through with default code/message */
    }
  }
  throw new ApiError(response.status, code, message, details);
}

/**
 * DELETE `/v1/preview-recordings/:id` — removes the row + S3 object.
 * Returns 204; callers should treat resolution as success.
 */
export async function deleteRecording(id: string): Promise<void> {
  await apiDelete(BASE + '/' + id);
}

/**
 * Session 8.0 Track B — typed wrappers for the public share-token surface
 * (`/v1/preview-recordings/:id/share-tokens` and the public resolver
 * `/v1/preview-recordings/share/:token`).
 *
 *   POST   /preview-recordings/:id/share-tokens          → createShareToken
 *   GET    /preview-recordings/:id/share-tokens          → listShareTokens
 *   DELETE /preview-recordings/share-tokens/:tokenId     → revokeShareToken
 *   GET    /preview-recordings/share/:token              → resolvePublicShare
 *
 * The first three reuse the JWT + X-Org-Id helpers in `apiRequest`. The
 * resolver (`resolvePublicShare`) intentionally bypasses every auth helper
 * — the token IS the auth, and pulling in a JWT would surface 401s on
 * legitimate anonymous traffic.
 */

/** POST `/v1/preview-recordings/:id/share-tokens` — mint a public share token. */
export async function createShareToken(
  recordingId: string,
  dto: CreateShareTokenDto,
): Promise<CreateShareTokenResponse> {
  return apiPost<CreateShareTokenResponse>(
    BASE + '/' + recordingId + '/share-tokens',
    dto,
  );
}

/** GET `/v1/preview-recordings/:id/share-tokens` — list active tokens. */
export async function listShareTokens(
  recordingId: string,
): Promise<RecordingShareToken[]> {
  return apiGet<RecordingShareToken[]>(
    BASE + '/' + recordingId + '/share-tokens',
  );
}

/** DELETE `/v1/preview-recordings/share-tokens/:tokenId` — revoke a token. */
export async function revokeShareToken(tokenId: string): Promise<void> {
  await apiDelete(BASE + '/share-tokens/' + tokenId);
}

/**
 * Public resolver for `/share/[token]` — bypasses every auth helper
 * because the URL is the auth. We hit `fetch` directly with no
 * Authorization or X-Org-Id headers; a 404 is the expected (and only)
 * way the api signals "invalid / expired / revoked / not-ready".
 */
export async function resolvePublicShare(
  token: string,
): Promise<PublicSharedRecording> {
  const url = env.apiBaseUrl + BASE + '/share/' + encodeURIComponent(token);
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'omit',
  });
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new ApiError(
      response.status,
      'NON_JSON_RESPONSE',
      'Expected JSON, got ' + (contentType || 'unknown'),
      null,
    );
  }
  const payload = (await response.json()) as
    | ApiSuccessResponse<PublicSharedRecording>
    | ApiErrorResponse;
  if (payload.success) {
    return payload.data;
  }
  throw new ApiError(
    response.status,
    payload.error.code,
    payload.error.message,
    payload.error.details,
  );
}


/**
 * PUT the recorded webm blob to the presigned S3/MinIO URL handed back
 * from `createPendingRecording`. Uses `XMLHttpRequest` because `fetch`
 * lacks upload-progress events — the modal needs a percentage to show
 * the user during long uploads.
 *
 * Notes:
 *  - The legacy endpoint signs the canonical `video/webm` Content-Type.
 *    A MediaRecorder blob can include codec parameters; those are useful
 *    capture metadata but must not replace the signed HTTP header.
 *  - No `Authorization` header — presigned URLs reject foreign auth on
 *    some S3-compatible servers (MinIO in particular).
 *  - Resolves on any 2xx, rejects with a typed `Error` otherwise. The
 *    caller (the recorder's `uploadTo` glue) translates the rejection
 *    into a `failRecording` call + a Sonner toast.
 */
export function uploadRecordingBlob(
  presignedUrl: string,
  blob: Blob,
  onProgress?: (loaded: number, total: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', presignedUrl);
    xhr.setRequestHeader('Content-Type', 'video/webm');
    if (onProgress) {
      xhr.upload.addEventListener('progress', (event: ProgressEvent) => {
        if (event.lengthComputable) {
          onProgress(event.loaded, event.total);
        }
      });
    }
    xhr.onload = (): void => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
        return;
      }
      reject(
        new Error(
          'S3 PUT failed: ' + xhr.status + ' ' + xhr.statusText,
        ),
      );
    };
    xhr.onerror = (): void => {
      reject(new Error('S3 PUT network error'));
    };
    xhr.onabort = (): void => {
      reject(new Error('S3 PUT aborted'));
    };
    xhr.send(blob);
  });
}

// ---------------------------------------------------------------------------
// Internals — list-with-meta fetch helpers.
// ---------------------------------------------------------------------------

function buildListUrl(query: { page: number; pageSize: number }): string {
  const url = new URL(env.apiBaseUrl + BASE);
  url.searchParams.set('page', String(query.page));
  url.searchParams.set('pageSize', String(query.pageSize));
  return url.toString();
}

function buildAuthHeaders(
  accessToken: string,
  activeOrgId: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: 'Bearer ' + accessToken,
  };
  if (activeOrgId) {
    headers['X-Org-Id'] = activeOrgId;
  }
  return headers;
}

/**
 * Parse a `{ success, data, meta }` envelope into a typed
 * `PaginatedResult<T>`. Mirrors `parseResponse` in api-client.ts but
 * preserves the top-level `meta` field that the recordings list endpoint
 * emits (Spec Section 18.4).
 */
async function parsePaginatedResponse<T>(
  response: Response,
): Promise<PaginatedResult<T>> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new ApiError(
      response.status,
      'NON_JSON_RESPONSE',
      'Expected JSON, got ' + (contentType || 'unknown'),
      null,
    );
  }
  const payload = (await response.json()) as
    | (ApiResponse<T[]> & { meta?: PaginatedResult<T>['meta'] })
    | ApiErrorResponse;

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
