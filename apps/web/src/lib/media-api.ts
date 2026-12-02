import type {
  ApiErrorResponse,
  ApiResponse,
  MediaAsset,
  MediaUploadStatus,
  MediaUploadGrantSnapshot,
  ReserveMediaUploadGrantRequest,
  MediaSortField,
  MediaType,
  PaginatedMediaAssets,
  PresignedUploadResponse,
  StorageUsage,
  StreamAuthType,
  StreamConnection,
  StreamProtocol,
  SortOrder,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import {
  ApiError,
  type ApiAuthContext,
  type ApiRequestOptions,
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  assertApiAuthContext,
  parseRetryAfterSeconds,
  refreshAccessToken,
} from './api-client';
import { env } from './env';
import { uploadControlledMedia, type ControlledUploadIntent } from './controlled-upload';

/**
 * Files at or above this size use the presigned-S3 direct-upload flow
 * (Track B, Session 6.3). Below the threshold the classic multipart
 * `POST /media/upload` path is still the cheapest option since it
 * bundles the row-insert, quota check, and enqueue in a single round
 * trip. Kept in sync with `MAX_UPLOAD_BYTES` in `media.controller.ts`.
 */
export const PRESIGNED_UPLOAD_THRESHOLD_BYTES = 200 * 1024 * 1024;

export function getMediaUploadStatus(id: string, options?: Pick<ApiRequestOptions, 'signal' | 'expectedAuthContext'>): Promise<MediaUploadStatus> {
  return apiGet<MediaUploadStatus>(`/media/${encodeURIComponent(id)}/upload-status`, options);
}

export function recoverMediaUpload(id: string, options?: Pick<ApiRequestOptions, 'signal' | 'expectedAuthContext'>): Promise<MediaAsset> {
  return apiPost<MediaAsset>(`/media/${encodeURIComponent(id)}/recover-upload`, {}, options);
}

/** Prepare/discover identity only; canUpload=false until the controlled transport is connected. */
export function reserveMediaUploadGrant(input: ReserveMediaUploadGrantRequest, options?: Pick<ApiRequestOptions, 'signal' | 'expectedAuthContext'>): Promise<MediaUploadGrantSnapshot> {
  return apiPost<MediaUploadGrantSnapshot>('/media/upload-grants', input, options);
}

export function getMediaUploadGrant(id: string, options?: Pick<ApiRequestOptions, 'signal' | 'expectedAuthContext'>): Promise<MediaUploadGrantSnapshot> {
  return apiGet<MediaUploadGrantSnapshot>(`/media/upload-grants/${encodeURIComponent(id)}`, options);
}

export function findMediaUploadGrant(clientNonce: string, options?: Pick<ApiRequestOptions, 'signal' | 'expectedAuthContext'>): Promise<MediaUploadGrantSnapshot> {
  return apiGet<MediaUploadGrantSnapshot>(`/media/upload-grants/by-nonce/${encodeURIComponent(clientNonce)}`, options);
}

export function cancelMediaUploadGrant(id: string, options?: Pick<ApiRequestOptions, 'signal' | 'expectedAuthContext'>): Promise<MediaUploadGrantSnapshot> {
  return apiPost<MediaUploadGrantSnapshot>(`/media/upload-grants/${encodeURIComponent(id)}/cancel`, {}, options);
}

type UploadRequestOptions = Pick<ApiRequestOptions, 'signal' | 'expectedAuthContext'>;

function mediaUploadContext(): ApiAuthContext {
  const { accessToken, activeOrgId, user } = useAuthStore.getState();
  if (!accessToken || !user?.id || !activeOrgId) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Select an authenticated workspace before uploading.', null);
  }
  return { userId: user.id, organizationId: activeOrgId };
}

function assertMediaUploadActive(options: UploadRequestOptions): void {
  assertApiAuthContext(options.expectedAuthContext);
  if (options.signal?.aborted) {
    throw new ApiError(0, 'UPLOAD_ABORTED', 'Upload was aborted.', null);
  }
}

function uncertainFinalization(id: string, retryAfterSeconds: number | null = null): ApiError {
  // The upload tray retries429 by sending the entire file again. A late
  // finalize/status/recovery429 must retain this upload's identity instead.
  return new ApiError(409, 'UPLOAD_FINALIZATION_UNCONFIRMED',
    `Upload finalization is not confirmed. Check media ${id} before starting another upload.`,
    { mediaId: id }, retryAfterSeconds);
}

function mayHaveFinalized(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 0 || error.status >= 500
      || (error.code === 'NON_JSON_RESPONSE' && error.status >= 200 && error.status < 300);
  }
  return error instanceof TypeError || error instanceof SyntaxError;
}

/**
 * Finalize one known direct upload. An uncertain reply permits one status
 * read and one confirmed-copy recovery; never resend bytes or retry finalize.
 * Throws on cancellation, authority changes or an unconfirmed outcome.
 */
export async function finalizeMediaUpload(id: string, options: UploadRequestOptions = {}): Promise<MediaAsset> {
  const requestOptions = { ...options, expectedAuthContext: options.expectedAuthContext ?? mediaUploadContext() };
  assertMediaUploadActive(requestOptions);
  try {
    const asset = await apiPost<MediaAsset>(`/media/${encodeURIComponent(id)}/finalize`, {}, requestOptions);
    assertMediaUploadActive(requestOptions);
    if (asset.id !== id) throw new ApiError(502, 'INVALID_UPLOAD_CONTRACT', 'Upload identity did not match.', null);
    return asset;
  } catch (error: unknown) {
    assertMediaUploadActive(requestOptions);
    if (error instanceof ApiError && error.status === 429) throw uncertainFinalization(id, error.retryAfterSeconds);
    if (!mayHaveFinalized(error)) {
      if (error instanceof ApiError) throw new ApiError(error.status, 'UPLOAD_FINALIZATION_FAILED', error.message, { mediaId: id }, error.retryAfterSeconds);
      throw error;
    }
  }

  return recoverKnownUpload(id, requestOptions, false);
}

async function recoverKnownUpload(id: string, requestOptions: UploadRequestOptions, allowPendingFinalize: boolean): Promise<MediaAsset> {
  assertMediaUploadActive(requestOptions);
  try {
    const status = await getMediaUploadStatus(id, requestOptions);
    assertMediaUploadActive(requestOptions);
    if (allowPendingFinalize && status.mediaId === id && status.phase === 'pending-upload' && status.canRecover === false) {
      return await finalizeMediaUpload(id, requestOptions);
    }
    const confirmed = status.mediaId === id
      && ((status.phase === 'verified-copy' && status.canRecover === true)
        || (['processing', 'ready', 'failed'].includes(status.phase) && status.canRecover === false));
    if (!confirmed) throw uncertainFinalization(id);
    const asset = await recoverMediaUpload(id, requestOptions);
    assertMediaUploadActive(requestOptions);
    if (asset.id !== id) throw uncertainFinalization(id);
    return asset;
  } catch (error: unknown) {
    assertMediaUploadActive(requestOptions);
    if (error instanceof ApiError && (error.status === 401 || error.status === 403 || error.status === 404)) throw error;
    throw uncertainFinalization(id, error instanceof ApiError ? error.retryAfterSeconds : null);
  }
}

export interface UploadProgress {
  loaded: number;
  total: number;
  percent: number;
}

export interface UploadMediaResult {
  asset: MediaAsset;
  duplicate: boolean;
}

export interface ListMediaFilter {
  cursor?: string;
  pageSize?: number;
  q?: string;
  mediaType?: MediaType;
  sortBy?: MediaSortField;
  sortOrder?: SortOrder;
  tags?: string[];
  /**
   * Folder scope (media-folders RFC §9). Absent ⇒ all media across every
   * folder; the literal `'root'` ⇒ only root-level (un-foldered) entries;
   * a folder UUID ⇒ that folder's direct children. Combines with `q` /
   * `mediaType` / `tags`.
   */
  folderId?: string;
}

export interface UpdateMediaInput {
  fileName?: string;
  tags?: string[];
}

function buildQueryString(filter: ListMediaFilter | undefined): string {
  if (!filter) return '';
  const params = new URLSearchParams();
  if (filter.cursor) params.set('cursor', filter.cursor);
  if (filter.pageSize !== undefined) params.set('pageSize', String(filter.pageSize));
  if (filter.q) params.set('q', filter.q);
  if (filter.mediaType) params.set('mediaType', filter.mediaType);
  if (filter.sortBy) params.set('sortBy', filter.sortBy);
  if (filter.sortOrder) params.set('sortOrder', filter.sortOrder);
  if (filter.tags && filter.tags.length > 0) params.set('tags', filter.tags.join(','));
  if (filter.folderId) params.set('folderId', filter.folderId);
  const s = params.toString();
  return s.length > 0 ? `?${s}` : '';
}

/** Shared XHR lifecycle for both file transports; headers are supplied explicitly. */
function sendMediaBytes(method: 'POST' | 'PUT', url: string, headers: Record<string, string>, body: File | FormData, totalBytes: number, options: UploadMediaOptions): Promise<XMLHttpRequest> {
  return new Promise((resolve, reject) => {
    assertMediaUploadActive(options);
    const xhr = new XMLHttpRequest();
    let settled = false;
    const cleanup = (): void => {
      options.signal?.removeEventListener('abort', abortUpload);
      xhr.onload = null; xhr.onerror = null; xhr.onabort = null; xhr.upload.onprogress = null;
    };
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true; cleanup(); reject(error);
    };
    const abortUpload = (): void => {
      fail(new ApiError(0, 'UPLOAD_ABORTED', 'Upload was aborted.', null));
      xhr.abort();
    };
    xhr.open(method, url, true);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => {
      try {
        assertMediaUploadActive(options);
        if (!options.onProgress || !event.lengthComputable) return;
        const total = event.total || totalBytes;
        options.onProgress({ loaded: event.loaded, total, percent: total > 0 ? Math.round(event.loaded / total * 100) : 0 });
      } catch (error: unknown) { fail(error); xhr.abort(); }
    };
    xhr.onload = () => {
      try {
        assertMediaUploadActive(options);
        if (settled) return;
        settled = true; cleanup(); resolve(xhr);
      } catch (error: unknown) { fail(error); }
    };
    xhr.onerror = () => fail(new ApiError(0, 'NETWORK_ERROR', 'Network error while uploading media.', null));
    xhr.onabort = () => fail(new ApiError(0, 'UPLOAD_ABORTED', 'Upload was aborted.', null));
    if (options.signal?.aborted) { abortUpload(); return; }
    options.signal?.addEventListener('abort', abortUpload, { once: true });
    try { assertMediaUploadActive(options); xhr.send(body); }
    catch (error: unknown) { fail(error); }
  });
}

async function sendUpload(file: File, options: UploadMediaOptions, accessToken: string, activeOrgId: string): Promise<UploadMediaResult> {
  const form = new FormData(); form.append('file', file, file.name);
  if (options.tags && options.tags.length > 0) form.append('tags', options.tags.join(','));
  const xhr = await sendMediaBytes('POST', `${env.apiBaseUrl}/media/upload`, { Authorization: `Bearer ${accessToken}`, 'X-Org-Id': activeOrgId }, form, file.size, options);
  assertMediaUploadActive(options);
  let payload: ApiResponse<MediaAsset> & { duplicate?: boolean };
  try { payload = JSON.parse(xhr.responseText) as ApiResponse<MediaAsset> & { duplicate?: boolean }; }
  catch { throw new ApiError(xhr.status, 'NON_JSON_RESPONSE', 'Upload response was not JSON.', null); }
  if (xhr.status >= 200 && xhr.status < 300 && payload.success) return { asset: payload.data, duplicate: Boolean(payload.duplicate) };
  const error = (payload as ApiErrorResponse).error;
  throw new ApiError(xhr.status, error?.code ?? 'UPLOAD_FAILED', error?.message ?? `Upload failed with status ${xhr.status}`, error?.details ?? null, parseRetryAfterSeconds(xhr.getResponseHeader('Retry-After')));
}

export interface UploadMediaOptions {
  controlledIntent?: ControlledUploadIntent;
  onControlledIntent?: (intent: ControlledUploadIntent) => void;
  expectedAuthContext?: ApiAuthContext;
  tags?: string[];
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
}

/**
 * Public entrypoint used by every upload caller. Transparently picks the
 * multipart or presigned-S3 path based on file size — callers get the
 * same `{asset, duplicate}` shape either way so the UI layer never has
 * to know which transport was used.
 */
export async function uploadMedia(
  file: File,
  options: UploadMediaOptions = {},
): Promise<UploadMediaResult> {
  const boundOptions = { ...options, expectedAuthContext: options.expectedAuthContext ?? mediaUploadContext() };
  assertMediaUploadActive(boundOptions);
  if (env.controlledUploadsEnabled) {
    let latestIntent = options.controlledIntent;
    const result = await uploadControlledMedia(file, { ...boundOptions, onControlledIntent: intent => {
      latestIntent = intent;
      options.onControlledIntent?.(intent);
    } });
    try {
      if (options.tags?.length) result.asset = await repairUploadedMediaTags(result.asset.id, options.tags, boundOptions);
      assertMediaUploadActive(boundOptions);
    } catch (error: unknown) {
      assertApiAuthContext(boundOptions.expectedAuthContext);
      if (boundOptions.signal?.aborted) throw new ApiError(409, 'CONTROLLED_UPLOAD_ALREADY_ADOPTED',
        'The upload already reached the library. Check that entry; it has not been deleted.',
        { intent: { ...latestIntent, grantId: result.asset.id, reservationAttempted: true, cancelRequested: true } });
      throw error;
    }
    return result;
  }
  if (file.size >= PRESIGNED_UPLOAD_THRESHOLD_BYTES) {
    return uploadMediaPresigned(file, boundOptions);
  }
  return uploadMediaMultipart(file, boundOptions);
}

async function uploadMediaMultipart(
  file: File,
  options: UploadMediaOptions,
): Promise<UploadMediaResult> {
  const { accessToken, activeOrgId } = useAuthStore.getState();
  if (!accessToken) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'No access token available.', null);
  }

  assertMediaUploadActive(options);
  if (!activeOrgId) throw new ApiError(401, 'UNAUTHENTICATED', 'No workspace selected.', null);
  try {
    const result = await sendUpload(file, options, accessToken, activeOrgId);
    assertMediaUploadActive(options);
    return result;
  } catch (error: unknown) {
    assertMediaUploadActive(options);
    if (error instanceof ApiError && error.status === 401) {
      const newAccess = await refreshAccessToken();
      assertMediaUploadActive(options);
      if (!newAccess) {
        throw error;
      }
      const result = await sendUpload(file, options, newAccess, activeOrgId);
      assertMediaUploadActive(options);
      return result;
    }
    throw error;
  }
}

/**
 * Presigned S3 direct-upload flow (Track B, Session 6.3):
 *
 *   1. Ask the API for a presigned PUT URL (validates quota + mime + size).
 *   2. XHR PUT the bytes straight to S3/MinIO — progress events keep the UI
 *      in sync.
 *   3. Finalize the protected copy; reconcile an uncertain reply once using
 *      the same media ID and a confirmed server checkpoint.
 *
 * The caller-facing return shape matches `uploadMediaMultipart`: duplicate
 * is always `false` here: the finalize response carries no duplicate flag.
 */
async function uploadMediaPresigned(
  file: File,
  options: UploadMediaOptions,
): Promise<UploadMediaResult> {
  const requestOptions = { signal: options.signal, expectedAuthContext: options.expectedAuthContext ?? mediaUploadContext() };
  assertMediaUploadActive(requestOptions);

  // Step 1 — sign. apiPost handles 401 refresh-retry transparently.
  const presign = await apiPost<PresignedUploadResponse>('/media/presigned-upload', {
    filename: file.name,
    size: file.size,
    mimeType: file.type,
  }, requestOptions);
  assertMediaUploadActive(requestOptions);

  let validUrl = false;
  try {
    const target = new URL(presign.uploadUrl);
    validUrl = ['https:', 'http:'].includes(target.protocol) && !target.username && !target.password;
  } catch { /* Malformed preparation must stop before any file bytes. */ }
  if (typeof presign.mediaId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(presign.mediaId)
    || !validUrl || presign.maxBytes !== file.size || typeof presign.contentType !== 'string' || presign.contentType.length === 0
    || presign.contentType.length > 128 || /[\r\n]/.test(presign.contentType)) {
    throw new ApiError(502, 'INVALID_UPLOAD_CONTRACT', 'Upload preparation is incomplete. Check the existing media entry before starting another upload.',
      { mediaId: typeof presign.mediaId === 'string' ? presign.mediaId : null });
  }

  // Step 2 — direct PUT to S3. Must use fetch or XHR WITHOUT the API's
  // auth headers — S3 rejects signatures that arrive alongside foreign
  // Authorization headers on some setups. XHR for onprogress support.
  try {
    const xhr = await sendMediaBytes('PUT', presign.uploadUrl, { 'Content-Type': presign.contentType }, file, file.size, { ...options, ...requestOptions });
    if (xhr.status < 200 || xhr.status >= 300) throw new ApiError(xhr.status, 'S3_UPLOAD_FAILED', `Direct S3 upload failed with HTTP ${xhr.status}.`, null);
  } catch (error: unknown) {
    assertMediaUploadActive(requestOptions);
    throw new ApiError(409, 'UPLOAD_TRANSPORT_UNCONFIRMED',
      `Upload transfer is not confirmed. Check media ${presign.mediaId} before starting another upload.`, { mediaId: presign.mediaId });
  }

  let asset = await finalizeMediaUpload(presign.mediaId, requestOptions);
  if (options.tags && options.tags.length > 0) asset = await repairUploadedMediaTags(asset.id, options.tags, requestOptions);
  return { asset, duplicate: false };
}

/** Retry a known upload by status/recovery (or pending finalize), never by resending bytes. */
export async function recoverUploadedMedia(id: string, options: UploadMediaOptions = {}): Promise<UploadMediaResult> {
  const requestOptions = { signal: options.signal, expectedAuthContext: options.expectedAuthContext ?? mediaUploadContext() };
  let asset = await recoverKnownUpload(id, requestOptions, true);
  if (options.tags && options.tags.length > 0) asset = await repairUploadedMediaTags(id, options.tags, requestOptions);
  assertMediaUploadActive(requestOptions);
  return { asset, duplicate: false };
}

/** Repair metadata for an already sent upload; a failed/uncertain PATCH keeps its media identity. */
export async function repairUploadedMediaTags(id: string, tags: string[], options: UploadRequestOptions = {}): Promise<MediaAsset> {
  const requestOptions = { ...options, expectedAuthContext: options.expectedAuthContext ?? mediaUploadContext() };
  assertMediaUploadActive(requestOptions);
  try {
    const asset = await apiPatch<MediaAsset>(`/media/${encodeURIComponent(id)}`, { tags }, requestOptions);
    assertMediaUploadActive(requestOptions);
    if (asset.id !== id) throw new ApiError(502, 'INVALID_UPLOAD_CONTRACT', 'Upload identity did not match.', null);
    return asset;
  } catch (error: unknown) {
    assertMediaUploadActive(requestOptions);
    throw new ApiError(409, 'UPLOAD_METADATA_FAILED',
      `Media ${id} was uploaded, but its tags could not be saved. Edit its tags in the media library.`,
      { mediaId: id }, error instanceof ApiError ? error.retryAfterSeconds : null);
  }
}

export interface AddEmbedMediaOptions {
  name?: string;
  tags?: string[];
  /**
   * P1b — iframe-reload cadence (seconds) for a published Google Slides deck /
   * Power BI report so it picks up edits on screen. Omit for no periodic reload
   * (Slides still auto-advances via its own `delayms`).
   */
  refreshSeconds?: number;
}

/**
 * Create an EMBED media asset from an external URL (YouTube / Vimeo / generic
 * webpage / Google Slides "publish to web" / Power BI "publish to web"). No
 * bytes are uploaded — the asset is framed by a sandboxed iframe at render
 * time. Returns the created asset (the API does not dedupe embeds, so there is
 * no `duplicate` flag).
 */
export async function addEmbedMedia(
  url: string,
  options: AddEmbedMediaOptions = {},
): Promise<MediaAsset> {
  return apiPost<MediaAsset>('/media/embed', {
    url,
    ...(options.name ? { name: options.name } : {}),
    ...(options.tags && options.tags.length > 0 ? { tags: options.tags } : {}),
    ...(options.refreshSeconds ? { refreshSeconds: options.refreshSeconds } : {}),
  });
}

/**
 * P1b — import a slide deck (.pptx/.ppt/.odp) or PDF. The server stores the
 * source DOCUMENT and (when a converter is online) renders per-page images
 * into a Playlist. Returns the source asset (status `processing`); poll it to
 * READY to find the generated `derivedPlaylistId`.
 */
export async function importOfficeDeck(
  file: File,
): Promise<UploadMediaResult> {
  const { accessToken, activeOrgId } = useAuthStore.getState();
  if (!accessToken) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'No access token available.', null);
  }
  const form = new FormData();
  form.append('file', file, file.name);
  const res = await fetch(`${env.apiBaseUrl}/media/office`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(activeOrgId ? { 'X-Org-Id': activeOrgId } : {}),
    },
    body: form,
  });
  const payload = (await res.json().catch(() => null)) as
    | (ApiResponse<MediaAsset> & { duplicate?: boolean })
    | null;
  if (res.ok && payload?.success) {
    return { asset: payload.data, duplicate: Boolean(payload.duplicate) };
  }
  const errorPayload = (payload as ApiErrorResponse | null)?.error;
  throw new ApiError(
    res.status,
    errorPayload?.code ?? 'OFFICE_IMPORT_FAILED',
    errorPayload?.message ?? `Deck import failed with status ${res.status}`,
    errorPayload?.details ?? null,
  );
}

// ── External video streams (HLS / progressive file, optional auth) ──

/**
 * Payload for creating/updating an authenticated stream connection. The
 * `secret` is WRITE-ONLY — it is never returned by the API. On update, omit
 * `secret` to keep it, send `''` to clear it, or a non-empty value to replace.
 */
export interface StreamConnectionInput {
  authType?: StreamAuthType;
  username?: string;
  headerName?: string;
  refreshEndpoint?: string;
  secret?: string;
}

export interface AddStreamInput extends StreamConnectionInput {
  url: string;
  protocol: StreamProtocol;
  name?: string;
  tags?: string[];
}

export interface UpdateStreamInput extends StreamConnectionInput {
  url?: string;
  protocol?: StreamProtocol;
  name?: string;
  tags?: string[];
}

/** The shape the stream endpoints return: the asset + its secret-free connection view. */
export interface StreamMutationResult {
  asset: MediaAsset;
  connection: StreamConnection | null;
}

/**
 * Create a STREAM media asset (played in a real <video> — HLS via hls.js or a
 * progressive file), optionally behind an authenticated connection. No bytes
 * are uploaded. The `secret` (if any) is encrypted server-side and never
 * returned. Returns the asset + the secret-free connection view.
 */
export async function addStream(input: AddStreamInput): Promise<StreamMutationResult> {
  return apiPost<StreamMutationResult>('/media/streams', input);
}

/** Update a STREAM asset + its auth connection (secret PATCH semantics — see DTO). */
export async function updateStream(
  id: string,
  input: UpdateStreamInput,
): Promise<StreamMutationResult> {
  return apiPatch<StreamMutationResult>(`/media/streams/${id}`, input);
}

/** Delete a STREAM asset (its auth connection cascades). */
export async function deleteStream(id: string): Promise<void> {
  await apiDelete(`/media/streams/${id}`);
}

/**
 * Fetch a stream asset's auth-connection view (never the secret — only
 * `hasSecret` + a masked hint). Returns null when no connection is configured.
 */
export async function getStreamConnection(id: string): Promise<StreamConnection | null> {
  return apiGet<StreamConnection | null>(`/media/streams/${id}/connection`);
}

export async function listMedia(filter?: ListMediaFilter): Promise<PaginatedMediaAssets> {
  return apiGet<PaginatedMediaAssets>(`/media${buildQueryString(filter)}`);
}

export async function getMedia(id: string): Promise<MediaAsset> {
  return apiGet<MediaAsset>(`/media/${id}`);
}

export async function updateMedia(id: string, input: UpdateMediaInput): Promise<MediaAsset> {
  return apiPatch<MediaAsset>(`/media/${id}`, input);
}

export async function deleteMedia(id: string): Promise<void> {
  await apiDelete(`/media/${id}`);
}

export async function getStorageUsage(): Promise<StorageUsage> {
  return apiGet<StorageUsage>('/media/usage');
}

/**
 * Track B (Session 6.8) — operator-initiated re-optimization.
 *
 * Re-enqueues the asset through the media worker so existing rows
 * pick up the new optimizer/transcoder settings without a re-upload.
 * Returns the BullMQ job id the API assigned (useful if we ever wire
 * a status poll on the operator UI).
 */
export async function reprocessMedia(id: string): Promise<{ jobId: string }> {
  return apiPost<{ jobId: string }>(`/media/${id}/reprocess`, {});
}
