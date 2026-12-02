import {
  MEDIA_UPLOAD_GRANT_PROTOCOL, MEDIA_UPLOAD_PART_BYTES, MEDIA_UPLOAD_GRANT_PROGRESS_PHASES,
  type MediaAsset, type MediaUploadCapabilities, type MediaUploadGrantSnapshot,
} from '@vewport/shared-types';
import { ApiError, apiGet, apiPatchBytes, apiPost, assertApiAuthContext, type ApiRequestOptions } from './api-client';
import type { UploadMediaOptions, UploadMediaResult } from './media-api';

/** In-memory queue identity. File bytes and storage credentials are never persisted. */
export interface ControlledUploadIntent {
  clientNonce: string;
  grantId?: string;
  reservationAttempted?: boolean;
  write?: { operationId: string; offset: number; bytes: number };
  finishOperationId?: string;
  cancelRequested?: boolean;
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
type RequestOptions = Pick<ApiRequestOptions, 'signal' | 'expectedAuthContext'>;
const PREFIX = '/media/upload-grants';

export function controlledIntentFromError(error: unknown): ControlledUploadIntent | undefined {
  if (!(error instanceof ApiError) || !error.code.startsWith('CONTROLLED_UPLOAD_')) return undefined;
  const details = error.details;
  if (typeof details !== 'object' || details === null || !('intent' in details)) return undefined;
  const intent = details.intent;
  if (typeof intent !== 'object' || intent === null || !('clientNonce' in intent)
    || typeof intent.clientNonce !== 'string' || !UUID.test(intent.clientNonce)) return undefined;
  // Identity comes from this client's own error, but validate all fields before reusing it.
  const candidate = intent as ControlledUploadIntent;
  if (candidate.grantId !== undefined && !UUID.test(candidate.grantId)) return undefined;
  if (candidate.finishOperationId !== undefined && !UUID.test(candidate.finishOperationId)) return undefined;
  if (candidate.write && (!UUID.test(candidate.write.operationId) || !Number.isSafeInteger(candidate.write.offset)
    || candidate.write.offset < 0 || !Number.isSafeInteger(candidate.write.bytes) || candidate.write.bytes <= 0
    || candidate.write.bytes > MEDIA_UPLOAD_PART_BYTES)) return undefined;
  if (candidate.cancelRequested !== undefined && typeof candidate.cancelRequested !== 'boolean') return undefined;
  return { ...candidate, ...(candidate.write ? { write: { ...candidate.write } } : {}) };
}

function active(options: RequestOptions): void {
  assertApiAuthContext(options.expectedAuthContext);
  if (options.signal?.aborted) throw new ApiError(0, 'UPLOAD_ABORTED', 'Upload was aborted.', null);
}

/** One bounded media intent, reconciled from durable server facts after uncertain replies. */
export async function uploadControlledMedia(file: File, options: UploadMediaOptions): Promise<UploadMediaResult> {
  let intent: ControlledUploadIntent = { ...(options.controlledIntent ?? { clientNonce: crypto.randomUUID() }) };
  const request: RequestOptions = { signal: options.signal, expectedAuthContext: options.expectedAuthContext };
  const save = (delta: Partial<ControlledUploadIntent>): void => {
    active(request);
    intent = { ...intent, ...delta };
    options.onControlledIntent?.(intent);
    active(request);
  };
  const held = (message: string, code = 'UNCONFIRMED'): ApiError => new ApiError(409, `CONTROLLED_UPLOAD_${code}`, message, { intent });
  const validate = (snapshot: MediaUploadGrantSnapshot): MediaUploadGrantSnapshot => {
    const progress = snapshot?.progress;
    if (!snapshot || !UUID.test(snapshot.id) || (intent.grantId && snapshot.id !== intent.grantId)
      || snapshot.clientNonce !== intent.clientNonce || snapshot.protocol !== MEDIA_UPLOAD_GRANT_PROTOCOL || snapshot.generation !== 1
      || snapshot.filename !== file.name || snapshot.expectedBytes !== file.size || snapshot.mimeType !== file.type
      || !progress || !MEDIA_UPLOAD_GRANT_PROGRESS_PHASES.includes(progress.phase)
      || !Number.isSafeInteger(progress.acceptedBytes) || progress.acceptedBytes < 0 || progress.acceptedBytes > file.size
      || (progress.writeOperationId !== null && !UUID.test(progress.writeOperationId))
      || (progress.finishOperationId !== null && !UUID.test(progress.finishOperationId))) {
      throw held('Upload status is incomplete. Keep this intent and check the library before starting another upload.', 'INVALID_CONTRACT');
    }
    return snapshot;
  };
  const read = async (req = request): Promise<MediaUploadGrantSnapshot> => {
    active(req);
    const snapshot = await apiGet<MediaUploadGrantSnapshot>(intent.grantId ? `${PREFIX}/${intent.grantId}`
      : `${PREFIX}/by-nonce/${intent.clientNonce}`, req);
    active(req);
    return validate(snapshot);
  };
  const report = (snapshot: MediaUploadGrantSnapshot): void => {
    active(request);
    const loaded = snapshot.progress!.acceptedBytes;
    options.onProgress?.({ loaded, total: file.size, percent: Math.floor(loaded / file.size * 100) });
    active(request);
  };
  // A mutation reply can be lost after it committed. Read once; never repeat the mutation here.
  const mutate = async (path: string, body: unknown): Promise<MediaUploadGrantSnapshot> => {
    active(request);
    try {
      const snapshot = await apiPost<MediaUploadGrantSnapshot>(path, body, { ...request, skipRefreshRetry: true });
      active(request);
      return validate(snapshot);
    } catch (error: unknown) {
      active(request);
      if (error instanceof ApiError && ['CONTROLLED_UPLOAD_INVALID_CONTRACT', 'AUTH_CONTEXT_CHANGED'].includes(error.code)) throw error;
      return read();
    }
  };
  const cancel = async (): Promise<never> => {
    assertApiAuthContext(request.expectedAuthContext);
    intent = { ...intent, cancelRequested: true };
    // A cancelled byte request cannot carry its already-aborted signal into retirement.
    const cleanup: RequestOptions = { expectedAuthContext: request.expectedAuthContext, signal: AbortSignal.timeout(5000) };
    try {
      const original = await read(cleanup);
      intent = { ...intent, grantId: original.id };
      if (original.progress!.phase === 'adopted') throw held('The upload already reached the library. Check that entry; it has not been deleted.', 'ALREADY_ADOPTED');
      if (['cancelled', 'expired'].includes(original.progress!.phase)) throw new ApiError(0, 'UPLOAD_ABORTED', 'Upload cancellation is confirmed.', null);
      const snapshot = validate(await apiPost<MediaUploadGrantSnapshot>(`${PREFIX}/${original.id}/cancel`, {}, { ...cleanup, skipRefreshRetry: true }));
      assertApiAuthContext(cleanup.expectedAuthContext);
      if (['cancelled', 'expired'].includes(snapshot.progress!.phase)) throw new ApiError(0, 'UPLOAD_ABORTED', 'Upload cancellation is confirmed.', null);
      throw held('Cancellation requested; cleanup is pending. Retry checks the original upload.', 'CANCELLATION_PENDING');
    } catch (error: unknown) {
      assertApiAuthContext(cleanup.expectedAuthContext);
      if (error instanceof ApiError && (error.code === 'UPLOAD_ABORTED' || error.code.startsWith('CONTROLLED_UPLOAD_'))) throw error;
      throw held('Cancellation is not confirmed. Retry checks and cancels the original upload.', 'CANCELLATION_UNCONFIRMED');
    }
  };

  try {
    active(request);
    if (intent.cancelRequested) return await cancel();
    if (!UUID.test(intent.clientNonce)) throw held('Upload intent is invalid.', 'INVALID_CONTRACT');
    const capabilities = await apiGet<MediaUploadCapabilities>(`${PREFIX}/capabilities`, request);
    active(request);
    if (!capabilities.enabled || capabilities.protocol !== MEDIA_UPLOAD_GRANT_PROTOCOL || capabilities.partBytes !== MEDIA_UPLOAD_PART_BYTES
      || !Number.isSafeInteger(capabilities.maxFileBytes) || !Array.isArray(capabilities.mimeTypes)
      || !capabilities.mimeTypes.includes(file.type) || file.size <= 0 || file.size > capabilities.maxFileBytes) {
      throw held('Controlled uploading is unavailable for this file. Check the server upload profile.', 'UNAVAILABLE');
    }
    let snapshot: MediaUploadGrantSnapshot;
    if (intent.reservationAttempted || intent.grantId) {
      try { snapshot = await read(); }
      catch (error: unknown) {
        active(request);
        // A missing nonce may be retried with that SAME nonce; SQL owns deduplication.
        if (!(error instanceof ApiError) || error.status !== 404 || intent.grantId) throw error;
        snapshot = await mutate(PREFIX, { clientNonce: intent.clientNonce, filename: file.name, size: file.size, mimeType: file.type });
      }
    } else {
      save({ reservationAttempted: true });
      snapshot = await mutate(PREFIX, { clientNonce: intent.clientNonce, filename: file.name, size: file.size, mimeType: file.type });
    }
    save({ grantId: snapshot.id });
    const path = `${PREFIX}/${snapshot.id}`;
    if (snapshot.progress!.phase === 'reserved') snapshot = await mutate(`${path}/start`, {});
    if (['preparing', 'preparation-unconfirmed'].includes(snapshot.progress!.phase)) snapshot = await mutate(`${path}/recover`, {});
    report(snapshot);
    while (['ready-for-chunks', 'bytes-acknowledged'].includes(snapshot.progress!.phase) && snapshot.progress!.acceptedBytes < file.size) {
      if (!snapshot.canUpload) throw held('This upload cannot accept more bytes. Keep the original intent.');
      const offset = snapshot.progress!.acceptedBytes;
      const bytes = Math.min(MEDIA_UPLOAD_PART_BYTES, file.size - offset);
      if (!intent.write || intent.write.offset !== offset) save({ write: { operationId: crypto.randomUUID(), offset, bytes } });
      const write = intent.write!;
      if (write.bytes !== bytes) throw held('The original chunk does not match this file.', 'INVALID_CONTRACT');
      active(request);
      try {
        snapshot = validate(await apiPatchBytes<MediaUploadGrantSnapshot>(`${path}/chunks/${write.operationId}/${offset}`, file.slice(offset, offset + bytes), request));
        active(request);
      } catch (error: unknown) {
        active(request);
        if (error instanceof ApiError && error.code === 'CONTROLLED_UPLOAD_INVALID_CONTRACT') throw error;
        snapshot = await read();
      }
      if (snapshot.progress!.writeOperationId !== write.operationId || snapshot.progress!.acceptedBytes !== offset + bytes
        || snapshot.progress!.phase !== (offset + bytes === file.size ? 'bytes-acknowledged' : 'ready-for-chunks')) throw held('Chunk acknowledgement is not confirmed. Retry checks the same upload; no new file is sent automatically.');
      report(snapshot);
    }
    if (snapshot.progress!.phase === 'bytes-acknowledged' && snapshot.progress!.acceptedBytes === file.size) {
      if (!intent.finishOperationId) save({ finishOperationId: crypto.randomUUID() });
      snapshot = await mutate(`${path}/complete`, { operationId: intent.finishOperationId });
    }
    if (snapshot.progress!.phase === 'completion-acknowledged') {
      // Repeating the caller identity verifies the acknowledged provider completion without completing twice.
      if (snapshot.progress!.finishOperationId !== intent.finishOperationId) throw held('Completion identity is not confirmed.');
      snapshot = await mutate(`${path}/complete`, { operationId: intent.finishOperationId });
    }
    if (['verified', 'adoption-unconfirmed'].includes(snapshot.progress!.phase)) snapshot = await mutate(`${path}/adopt`, {});
    if (snapshot.progress!.phase !== 'adopted') throw held('Upload is held at an unconfirmed checkpoint. Retry checks the original intent.');
    active(request);
    const asset = await apiGet<MediaAsset>(`/media/${snapshot.id}`, request);
    active(request);
    if (asset.id !== snapshot.id) throw held('The library entry does not match this upload.', 'INVALID_CONTRACT');
    return { asset, duplicate: false };
  } catch (error: unknown) {
    assertApiAuthContext(request.expectedAuthContext);
    if (error instanceof ApiError && error.code.startsWith('CONTROLLED_UPLOAD_CANCELLATION_')) throw error;
    if (request.signal?.aborted && intent.reservationAttempted) return cancel();
    if (request.signal?.aborted && !intent.reservationAttempted) throw new ApiError(0, 'UPLOAD_ABORTED', 'Upload was aborted before reservation.', null);
    if (error instanceof ApiError && (error.code === 'UPLOAD_ABORTED' || error.code.startsWith('CONTROLLED_UPLOAD_'))) throw error;
    throw held(error instanceof ApiError ? `${error.message} Retry keeps the original upload.` : 'Upload response is unconfirmed. Retry keeps the original upload.');
  }
}
