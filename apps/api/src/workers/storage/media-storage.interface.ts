import type { Readable } from 'stream';

export interface MediaStoragePutResult {
  url: string;
  storageKey: string;
}

export interface MediaStorage {
  /** Read-only bounded private-object verification; never starts a copy. */
  verifyObjectDigest?(key: string, contentType: string, expectedBytes: number, signal: AbortSignal): Promise<{ sha256: string; contentLength: number }>;

  /** Optional capability: one copy attempt, then bounded destination readback; never fall back to adopting a writable source. */
  copyObjectVerified?(
    sourceKey: string,
    destinationKey: string,
    contentType: string,
    expectedBytes: number,
    signal: AbortSignal,
  ): Promise<{ sha256: string; contentLength: number }>;

  putObject(
    key: string,
    body: Buffer | Readable,
    contentType: string,
    contentLength?: number,
    signal?: AbortSignal,
  ): Promise<MediaStoragePutResult>;

  /**
   * Track A (Session 6.3) — streaming multipart upload used by the HLS
   * transcode worker. Returns void because the caller addresses children
   * by relative path inside the master manifest and does not need a public
   * URL per object.
   */
  putObjectStream(
    key: string,
    body: NodeJS.ReadableStream | Buffer | string,
    contentType: string,
  ): Promise<void>;

  getObject(key: string): Promise<Buffer>;

  deleteObject(key: string, signal?: AbortSignal): Promise<void>;

  getPresignedUrl(key: string, ttlSeconds: number): Promise<string>;

  /**
   * Track B (Session 6.3) — issue a short-lived S3 PUT URL so the browser
   * can upload directly to the bucket (bypassing the API's multipart size
   * cap). When `contentLength` is supplied it is baked into the signature
   * (an EXACT-match requirement, so use it only when the caller knows the
   * precise byte size — e.g. the ≥ 200 MB direct-media flow). OMIT it for a
   * variable-size body (e.g. the screen snapshot, whose size isn't known at
   * sign time); signing the cap instead would force every upload to be
   * exactly that many bytes and 403 the real, smaller body. The size cap for
   * such uploads is enforced server-side at commit via `headObject`.
   */
  getPresignedUploadUrl(
    key: string,
    contentType: string,
    contentLength?: number,
    ttlSeconds?: number,
  ): Promise<string>;

  /**
   * Track B (Session 6.3) — `HEAD` an object to confirm a presigned PUT
   * succeeded + read back the authoritative size + ETag. Returns `null`
   * when the object does not exist so callers can retry.
   */
  headObject(
    key: string,
    signal?: AbortSignal,
  ): Promise<{ contentLength: number; etag: string } | null>;

  /**
   * Session 8.1 Track B — initiate a multipart upload at `key` with the
   * given content type. Returns the S3-issued `uploadId` the caller
   * passes back to every subsequent multipart call.
   *
   * The `uploadId` is opaque; the caller must persist it on the row
   * for the duration of the upload (S3 retains the in-progress upload
   * for 7 days by default; a sweeper can prune older orphans).
   */
  createMultipartUpload(key: string, contentType: string): Promise<string>;

  /**
   * Session 8.1 Track B — issue a presigned PUT URL for one part of an
   * in-progress multipart upload.
   *
   * `partNumber` is 1-based and must be ≤ 10,000 (S3 hard cap).
   * `ttlSeconds` defaults to 1 hour, matching the single-PUT presign.
   *
   * The caller PUTs the part's bytes to the URL and captures the
   * `ETag` response header to feed into `completeMultipartUpload`.
   */
  getPresignedPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    ttlSeconds?: number,
  ): Promise<string>;

  /**
   * Session 8.1 Track B — complete a multipart upload by submitting
   * the ordered `(partNumber, etag)` list to S3. The bucket merges
   * the parts and the resulting object becomes available at `key`.
   *
   * Throws on any S3 error — the caller is expected to map this to
   * a NestJS exception and roll the row back (or mark it failed).
   */
  completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>,
  ): Promise<void>;

  /**
   * Session 8.1 Track B — abort an in-progress multipart upload,
   * releasing every part S3 has buffered so far. Idempotent — a stale
   * upload id resolves successfully so callers can retry cleanup safely.
   */
  abortMultipartUpload(key: string, uploadId: string): Promise<void>;
}
