'use client';

import {
  abortMultipartRecording,
  completeMultipartRecording,
  initMultipartRecording,
} from '@/lib/recordings-api';
import { assertApiAuthContext, type ApiAuthContext } from './api-client';

/**
 * Session 8.1 Track B — chunked / resumable upload for live-preview
 * recordings.
 *
 * Splits a recording `Blob` into 8 MiB parts, PUTs them to per-part
 * presigned S3 URLs with bounded parallelism (3 concurrent PUTs by
 * default), retries each part with exponential backoff (500/1500/3000 ms)
 * up to 3 times, reports cumulative byte progress through `onProgress`,
 * and finalizes by calling the multipart-complete endpoint.
 *
 * Flow:
 *   1. POST /v1/preview-recordings/multipart-init   → recordingId, uploadId, partUrls[], partSize
 *   2. PUT  partUrls[i] for each part (parallel, retry, capture ETag)
 *   3. POST /v1/preview-recordings/:id/multipart-complete with { uploadId, parts: [{ partNumber, etag }] }
 *
 * Failures:
 *   - On any part failing all retries (or any non-AbortError): call
 *     /multipart-abort (best-effort) and reject with a typed `Error`.
 *   - On `signal.aborted`: same cleanup, then reject with an
 *     `AbortError` (DOMException-shaped) so callers can branch on
 *     `err.name === 'AbortError'`.
 */

export interface RecordingUploadOptions {
  recordingBlob: Blob;
  mimeType: string;
  screenId?: string;
  sessionId?: string;
  /** Bytes per part. Defaults to 8 MiB. Must be ≥ 5 MiB (S3 minimum). */
  partSize?: number;
  /** Max concurrent PUTs in flight at any time. Defaults to 3. */
  parallelism?: number;
  /** Max retry attempts for any single part (in addition to the first try). Defaults to 3. */
  maxRetriesPerPart?: number;
  /** Cumulative-bytes progress callback. Fires once per part completion. */
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
  /** Optional cancellation. Aborting calls /multipart-abort + rejects with AbortError. */
  signal?: AbortSignal;
  expectedAuthContext?: ApiAuthContext;
}

export interface RecordingUploadResult {
  recordingId: string;
}

const DEFAULT_PART_SIZE = 8 * 1024 * 1024;
const DEFAULT_PARALLELISM = 3;
const DEFAULT_MAX_RETRIES = 3;
const RETRY_BACKOFF_MS: ReadonlyArray<number> = [500, 1500, 3000];

/**
 * Public uploader entrypoint. Returns the new server-side recording id
 * after S3 has merged the parts and the row is in `processing`. Caller
 * (the recorder UI) decides whether to also POST `/finalize` — Track B
 * does not finalize on the caller's behalf because the chunked path
 * already stamps `endedAt` + `sizeBytes` server-side via `headObject`.
 */
export async function uploadRecordingChunked(
  opts: RecordingUploadOptions,
): Promise<RecordingUploadResult> {
  const partSize = opts.partSize ?? DEFAULT_PART_SIZE;
  const parallelism = Math.max(1, opts.parallelism ?? DEFAULT_PARALLELISM);
  const maxRetries = opts.maxRetriesPerPart ?? DEFAULT_MAX_RETRIES;
  const totalBytes = opts.recordingBlob.size;

  if (totalBytes <= 0) {
    throw new Error('uploadRecordingChunked: recordingBlob is empty');
  }
  if (partSize <= 0) {
    throw new Error('uploadRecordingChunked: partSize must be > 0');
  }

  // Throw early if the caller has already aborted before we hit the network.
  throwIfAborted(opts.signal);
  assertApiAuthContext(opts.expectedAuthContext);

  // 1) Init.
  const init = await initMultipartRecording({
    totalBytes,
    partSize,
    mimeType: opts.mimeType,
    screenId: opts.screenId,
    sessionId: opts.sessionId,
  }, opts.expectedAuthContext ? { expectedAuthContext: opts.expectedAuthContext } : undefined);
  const { recordingId, uploadId } = init;
  const negotiatedPartSize = init.partSize;
  const partUrls = init.partUrls;

  if (!Array.isArray(partUrls) || partUrls.length === 0) {
    await safeAbort(recordingId, uploadId, opts.expectedAuthContext);
    throw new Error('uploadRecordingChunked: server returned no part URLs');
  }

  // Slice the blob according to the SERVER-NEGOTIATED part size — the
  // server may have substituted a different value if our request was
  // out-of-policy. The signed URLs were issued for that size, not ours.
  const slices = sliceBlob(opts.recordingBlob, negotiatedPartSize);
  if (slices.length !== partUrls.length) {
    await safeAbort(recordingId, uploadId, opts.expectedAuthContext);
    throw new Error(
      'uploadRecordingChunked: part-count mismatch (slices=' +
        slices.length + ', urls=' + partUrls.length + ')',
    );
  }

  // 2) Upload parts with bounded parallelism, retries, and progress.
  const completedParts: Array<{ partNumber: number; etag: string }> = new Array(
    partUrls.length,
  );
  let uploadedBytes = 0;

  // Worker pool: each worker pulls the next part index from a shared
  // cursor until exhausted. Errors from any worker abort the whole pool.
  let nextIndex = 0;
  let firstError: Error | null = null;

  const work = async (): Promise<void> => {
    while (firstError === null) {
      throwIfAborted(opts.signal);
      const i = nextIndex;
      if (i >= slices.length) return;
      nextIndex = i + 1;

      const url = partUrls[i];
      const slice = slices[i];
      if (url === undefined || slice === undefined) {
        // Defensive: index validity checked above (i < slices.length and
        // partUrls.length === slices.length). The `noUncheckedIndexedAccess`
        // strict flag still surfaces as `T | undefined`, so guard explicitly.
        if (firstError === null) {
          firstError = new Error(
            'uploadRecordingChunked: missing slice/url at index ' + String(i),
          );
        }
        return;
      }
      try {
        const etag = await uploadPartWithRetry(
          url,
          slice,
          opts.mimeType,
          maxRetries,
          opts.signal,
          opts.expectedAuthContext,
        );
        completedParts[i] = { partNumber: i + 1, etag };
        uploadedBytes += slice.size;
        if (opts.onProgress) {
          try {
            opts.onProgress(uploadedBytes, totalBytes);
          } catch {
            // onProgress is purely advisory — never let a thrown
            // observer kill the upload.
          }
        }
      } catch (err: unknown) {
        if (firstError === null) {
          // DOMException is not always `instanceof Error` (notably in some
          // jsdom versions); fall back to constructing a real Error that
          // preserves the original `name` so callers can still pattern
          // match on `err.name === 'AbortError'`.
          if (err instanceof Error) {
            firstError = err;
          } else if (
            typeof err === 'object' &&
            err !== null &&
            'name' in err &&
            typeof (err as { name: unknown }).name === 'string'
          ) {
            const wrap = new Error(
              'message' in err && typeof (err as { message: unknown }).message === 'string'
                ? (err as { message: string }).message
                : String(err),
            );
            wrap.name = (err as { name: string }).name;
            firstError = wrap;
          } else {
            firstError = new Error(String(err));
          }
        }
        return;
      }
    }
  };

  const workers: Array<Promise<void>> = [];
  const workerCount = Math.min(parallelism, slices.length);
  for (let i = 0; i < workerCount; i += 1) {
    workers.push(work());
  }
  await Promise.all(workers);

  if (firstError !== null) {
    await safeAbort(recordingId, uploadId, opts.expectedAuthContext);
    throw firstError;
  }

  // Defensive: every slot must be populated.
  for (let i = 0; i < completedParts.length; i += 1) {
    if (!completedParts[i]) {
      await safeAbort(recordingId, uploadId, opts.expectedAuthContext);
      throw new Error(
        'uploadRecordingChunked: part ' + String(i + 1) + ' missing after upload loop',
      );
    }
  }

  // 3) Complete.
  try {
    throwIfAborted(opts.signal);
    await completeMultipartRecording(recordingId, {
      uploadId,
      parts: completedParts,
    }, opts.expectedAuthContext ? { expectedAuthContext: opts.expectedAuthContext } : undefined);
  } catch (err: unknown) {
    await safeAbort(recordingId, uploadId, opts.expectedAuthContext);
    throw err instanceof Error ? err : new Error(String(err));
  }

  return { recordingId };
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

function sliceBlob(blob: Blob, partSize: number): Blob[] {
  const out: Blob[] = [];
  let offset = 0;
  while (offset < blob.size) {
    const end = Math.min(offset + partSize, blob.size);
    out.push(blob.slice(offset, end, blob.type));
    offset = end;
  }
  return out;
}

/**
 * PUT a single part, retrying on transient failure with exponential
 * backoff. Returns the `ETag` response header on success.
 *
 * "Transient" = network error or any 5xx. 4xx responses are NOT retried
 * (the signature is wrong, the part is malformed, etc.) — re-trying
 * those would burn quota and time without effect.
 *
 * AbortSignal handling: every fetch gets the signal so a mid-PUT abort
 * surfaces as an `AbortError` immediately rather than waiting for the
 * round-trip to finish.
 */
async function uploadPartWithRetry(
  url: string,
  part: Blob,
  mimeType: string,
  maxRetries: number,
  signal?: AbortSignal,
  expectedAuthContext?: ApiAuthContext,
): Promise<string> {
  let attempt = 0;
  // Total attempts = 1 initial + maxRetries retries. Loop exits via
  // return on success or throw on permanent / exhausted-retry failure.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    throwIfAborted(signal);
    assertApiAuthContext(expectedAuthContext);
    try {
      const response = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': mimeType },
        body: part,
        signal,
      });
      if (response.ok) {
        const etag = response.headers.get('etag') ?? response.headers.get('ETag');
        if (!etag || etag.length === 0) {
          throw new Error('S3 PUT returned 2xx but no ETag header');
        }
        return etag;
      }
      // 4xx → permanent. Bail without retry.
      if (response.status >= 400 && response.status < 500) {
        throw new Error(
          'S3 PUT failed with non-retriable ' + response.status + ' ' + response.statusText,
        );
      }
      // 5xx → fall through to retry.
      throw new Error(
        'S3 PUT failed with retriable ' + response.status + ' ' + response.statusText,
      );
    } catch (err: unknown) {
      // AbortError must propagate immediately.
      if (isAbortError(err)) {
        throw err;
      }
      // Permanent error → re-throw.
      if (err instanceof Error && err.message.includes('non-retriable')) {
        throw err;
      }
      if (attempt >= maxRetries) {
        throw err instanceof Error ? err : new Error(String(err));
      }
      // `noUncheckedIndexedAccess` returns `number | undefined`; the
      // bounded index lookup above guarantees a value, but the explicit
      // fallback keeps the type strict.
      const delay =
        RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)] ??
        RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1] ??
        500;
      attempt += 1;
      await sleep(delay, signal);
    }
  }
}

async function safeAbort(recordingId: string, uploadId: string, expectedAuthContext?: ApiAuthContext): Promise<void> {
  try {
    await abortMultipartRecording(recordingId, { uploadId }, expectedAuthContext ? { expectedAuthContext } : undefined);
  } catch {
    // Best-effort — the row may already be gone, the api may be down,
    // or the abort may race the retention sweep. None of those should
    // surface as a secondary error to the caller.
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal && signal.aborted) {
    throw makeAbortError();
  }
}

function isAbortError(err: unknown): boolean {
  if (err instanceof Error) {
    return err.name === 'AbortError';
  }
  if (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    typeof (err as { name: unknown }).name === 'string'
  ) {
    return (err as { name: string }).name === 'AbortError';
  }
  return false;
}

function makeAbortError(): Error {
  // Prefer the platform DOMException when available so consumers that
  // pattern-match on `err instanceof DOMException` keep working.
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Upload aborted', 'AbortError');
  }
  const e = new Error('Upload aborted');
  e.name = 'AbortError';
  return e;
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(makeAbortError());
      return;
    }
    let onAbort: (() => void) | null = null;
    const handle = setTimeout(() => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) {
      onAbort = (): void => {
        clearTimeout(handle);
        reject(makeAbortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}
