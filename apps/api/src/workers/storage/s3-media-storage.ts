import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';
import { boundedObjectDigest } from '../../common/util/bounded-object-digest.util';
import { s3PathStyle } from '../../common/util/s3-path-style.util';
import type { EnvConfig } from '../../config/app.config';
import type {
  MediaStorage,
  MediaStoragePutResult,
} from './media-storage.interface';

const MAX_VERIFIED_OBJECT_BYTES = 5 * 1024 * 1024 * 1024;

/**
 * S3-compatible object storage. Talks to MinIO in dev (via
 * STORAGE_ENDPOINT + forcePathStyle) and AWS/R2/Wasabi in prod via the
 * same SDK — no per-driver branching beyond the endpoint + path-style toggle.
 * See DECISIONS #71.
 */
@Injectable()
export class S3MediaStorage implements MediaStorage {
  private readonly logger = new Logger(S3MediaStorage.name);
  private readonly client: S3Client;
  // Used solely for getSignedUrl(): a separate client bound to the
  // browser-facing endpoint so the signature is valid against the
  // hostname the browser will actually hit. AWS SigV4 signs the host
  // header, so signing with the internal endpoint and rewriting the
  // host afterwards would invalidate the signature.
  private readonly signingClient: S3Client;
  private readonly bucket: string;
  private readonly endpoint: string | undefined;
  private readonly publicEndpoint: string | undefined;
  private readonly cdnUrl: string | undefined;
  private readonly driver: 'minio' | 's3';
  private readonly singleAttemptOptions: S3ClientConfig;

  constructor(config: ConfigService<EnvConfig, true>) {
    const endpoint = config.get('STORAGE_ENDPOINT', { infer: true });
    const publicEndpoint = config.get('STORAGE_PUBLIC_ENDPOINT', { infer: true });
    this.driver = config.get('STORAGE_DRIVER', { infer: true });
    this.bucket = config.get('STORAGE_BUCKET', { infer: true });
    this.endpoint = endpoint && endpoint.length > 0 ? endpoint : undefined;
    this.publicEndpoint =
      publicEndpoint && publicEndpoint.length > 0 ? publicEndpoint : this.endpoint;
    const cdn = config.get('STORAGE_CDN_URL', { infer: true });
    this.cdnUrl = cdn && cdn.length > 0 ? cdn : undefined;

    const region = config.get('STORAGE_REGION', { infer: true });
    const credentials = {
      accessKeyId: config.get('STORAGE_ACCESS_KEY', { infer: true }),
      secretAccessKey: config.get('STORAGE_SECRET_KEY', { infer: true }),
    };
    const forcePathStyle = s3PathStyle(config.get('STORAGE_FORCE_PATH_STYLE', { infer: true }), this.driver);

    // AWS SDK ≥ 3.729 defaults `requestChecksumCalculation` to
    // 'WHEN_SUPPORTED', which injects an `x-amz-checksum-crc32` placeholder
    // into presigned PUT URLs. The browser/player then PUTs the real body
    // whose CRC32 differs from the signed placeholder, so MinIO (and S3)
    // reject the upload with 403 — this silently broke the screen-snapshot
    // and direct-media presigned uploads when the `^3.400.0` range floated
    // past that version. Pin both clients to 'WHEN_REQUIRED' so a checksum
    // is only added when the operation model actually mandates it (never for
    // a presigned PutObject), restoring pre-bump behaviour. Response side is
    // pinned to match so a GET never fails validating a checksum MinIO may
    // not return.
    const checksumConfig = {
      requestChecksumCalculation: 'WHEN_REQUIRED' as const,
      responseChecksumValidation: 'WHEN_REQUIRED' as const,
    };

    const clientOptions: S3ClientConfig = {
      region,
      endpoint: this.endpoint,
      forcePathStyle,
      credentials,
      ...checksumConfig,
    };
    this.singleAttemptOptions = { ...clientOptions, maxAttempts: 1 };
    this.client = new S3Client(clientOptions);
    this.signingClient =
      this.publicEndpoint && this.publicEndpoint !== this.endpoint
        ? new S3Client({
            region,
            endpoint: this.publicEndpoint,
            forcePathStyle,
            credentials,
            ...checksumConfig,
          })
        : this.client;
  }

  async putObject(
    key: string,
    body: Buffer | Readable,
    contentType: string,
    contentLength?: number,
    signal?: AbortSignal,
  ): Promise<MediaStoragePutResult> {
    signal?.throwIfAborted();
    const params = {
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: contentLength,
    };
    if (signal) {
      // Bounded widget buffers use a cancellable single-object PUT.
      await this.client.send(new PutObjectCommand(params), { abortSignal: signal });
    } else {
      const uploader = new Upload({ client: this.client, params });
      await uploader.done();
    }
    const url = this.publicUrlFor(key);
    this.logger.log('Object stored');
    return { url, storageKey: key };
  }

  /** Caller durably owns this unique destination before invoking its only write attempt. */
  async copyObjectVerified(sourceKey: string, destinationKey: string, contentType: string, expectedBytes: number, signal: AbortSignal): Promise<{ sha256: string; contentLength: number }> {
    // CopyObject's protocol cap, not an organization or commercial entitlement.
    if (sourceKey === destinationKey || !sourceKey || !destinationKey || !Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > MAX_VERIFIED_OBJECT_BYTES) {
      throw new Error('Protected object copy parameters are invalid');
    }
    signal.throwIfAborted();
    const client = new S3Client(this.singleAttemptOptions);
    try {
      // A retry after a lost copy reply could overwrite already-verified bytes.
      // This separate client sends ONE copy attempt; uncertainty stays owned.
      const copied = await client.send(new CopyObjectCommand({
        Bucket: this.bucket, Key: destinationKey,
        CopySource: [this.bucket, ...sourceKey.split('/')].map(encodeURIComponent).join('/'),
        MetadataDirective: 'REPLACE', ContentType: contentType,
      }), { abortSignal: signal });
      if (!copied.CopyObjectResult?.ETag) throw new Error('Protected copy completion was not confirmed');
      const result = await this.readVerifiedObject(client, destinationKey, contentType, expectedBytes, signal);
      this.logger.log('Protected object copied and verified');
      return result;
    } catch {
      // Provider errors can retain signed paths, body data and credentials.
      this.logger.error('Protected object copy did not confirm verified completion', new Error('Protected object copy did not confirm verified completion').stack);
      throw new Error('Protected object copy outcome is unavailable');
    } finally {
      client.destroy();
    }
  }

  async verifyObjectDigest(key: string, contentType: string, expectedBytes: number, signal: AbortSignal): Promise<{ sha256: string; contentLength: number }> {
    if (!key || !Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > MAX_VERIFIED_OBJECT_BYTES) throw new Error('Protected object verification parameters are invalid');
    signal.throwIfAborted();
    const client = new S3Client(this.singleAttemptOptions);
    try {
      const result = await this.readVerifiedObject(client, key, contentType, expectedBytes, signal);
      this.logger.log('Protected object readback verified');
      return result;
    } catch {
      this.logger.error('Protected object readback did not confirm completion', new Error('Protected object readback did not confirm completion').stack);
      throw new Error('Protected object verification outcome is unavailable');
    } finally { client.destroy(); }
  }

  private async readVerifiedObject(client: S3Client, key: string, contentType: string, expectedBytes: number, signal: AbortSignal): Promise<{ sha256: string; contentLength: number }> {
    let body: Readable | undefined;
    const abortBody = (): void => { body?.destroy(); };
    try {
      const output = await client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }), { abortSignal: signal });
      if (!(output.Body instanceof Readable)) throw new Error('Protected object stream is unavailable');
      body = output.Body;
      signal.addEventListener('abort', abortBody, { once: true });
      signal.throwIfAborted();
      if (output.ContentLength !== expectedBytes || output.ContentType !== contentType) throw new Error('Protected object metadata does not match its reservation');
      return await boundedObjectDigest(body, expectedBytes, signal);
    } finally {
      signal.removeEventListener('abort', abortBody);
      body?.destroy();
    }
  }

  /**
   * Track A (Session 6.3) — stream or small-buffer upload with multipart
   * chunking, used by the HLS transcode worker to upload each `.ts` segment
   * and the `playlist.m3u8` / `master.m3u8` manifests.
   *
   * Prefer this over `putObject` when the caller only needs fire-and-forget
   * success (no `MediaStoragePutResult` is returned — we don't need the
   * public URL for HLS children since the master manifest references them
   * by relative path and the API serves them via a presigned redirect).
   *
   * `queueSize: 4` / `partSize: 5MB` match AWS SDK defaults; explicit for
   * visibility.
   */
  async putObjectStream(
    key: string,
    body: NodeJS.ReadableStream | Buffer | string,
    contentType: string,
  ): Promise<void> {
    try {
      await new Upload({
        client: this.client,
        params: {
          Bucket: this.bucket,
          Key: key,
          // The SDK's `Body` type is `StreamingBlobPayloadInputTypes` which
          // includes `Readable`, `Buffer`, `Uint8Array`, `string`, `Blob`,
          // and `ReadableStream<Uint8Array>`. `NodeJS.ReadableStream` is
          // a structural subset of `Readable` at runtime (the worker passes
          // `fs.createReadStream`), but TS doesn't know that — cast through
          // `Readable` so the check passes without widening the public
          // interface signature (callers still see the friendlier union).
          Body: body as Readable | Buffer | string,
          ContentType: contentType,
        },
        queueSize: 4,
        partSize: 5 * 1024 * 1024,
      }).done();
      this.logger.log('Object stream stored');
    } catch (error: unknown) {
      this.logger.error('Object stream upload failed', new Error('Object stream upload failed').stack);
      throw error;
    }
  }

  async getObject(key: string): Promise<Buffer> {
    const output = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    const body = output.Body;
    if (!body) {
      throw new Error('Object storage returned an empty response body');
    }
    const chunks: Buffer[] = [];
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  async deleteObject(key: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      { abortSignal: signal },
    );
    this.logger.log('Object deleted');
  }

  async getPresignedUrl(key: string, ttlSeconds: number): Promise<string> {
    return getSignedUrl(
      this.signingClient,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn: ttlSeconds },
    );
  }

  /**
   * Track B (Session 6.3) — issue a presigned PUT URL for a direct browser
   * upload. The signed `ContentType` + `ContentLength` are enforced by S3
   * at upload time, so a client that tampers with either header gets a
   * 403 from the bucket rather than a silent mismatch.
   *
   * Default TTL is 1 hour — matches the browser's typical session budget
   * for a ≥ 200 MB upload on a residential connection, and short enough
   * that a leaked URL becomes useless before the user notices.
   */
  async getPresignedUploadUrl(
    key: string,
    contentType: string,
    contentLength?: number,
    ttlSeconds = 3600,
  ): Promise<string> {
    // Only sign ContentLength when the caller knows the exact byte size.
    // S3 signs it as an EXACT-match header, so baking a size CAP here (as the
    // snapshot path used to) forces the body to be exactly that many bytes
    // and 403s the real, smaller upload. A variable-size caller omits it and
    // relies on the post-upload `headObject` size check at commit instead.
    return getSignedUrl(
      this.signingClient,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
        ...(contentLength !== undefined ? { ContentLength: contentLength } : {}),
      }),
      {
        expiresIn: ttlSeconds,
        // The S3 presigner excludes Content-Type by default. Explicit signing
        // prevents a same-size PUT from replacing the declared object type.
        signableHeaders: new Set(['content-type']),
      },
    );
  }

  /**
   * Track B (Session 6.3) — verify that a presigned upload actually
   * landed. The `finalize` endpoint retries this up to 3× with backoff
   * to cover the short S3 read-after-write consistency window (eventual
   * for metadata on some regions; strong on AWS us-east-1 since 12/2020
   * but we code defensively for MinIO / R2 / Wasabi).
   *
   * Returns `null` on 404 so callers can distinguish "not uploaded yet"
   * from a real transport error.
   */
  async headObject(
    key: string,
    signal?: AbortSignal,
  ): Promise<{ contentLength: number; etag: string } | null> {
    try {
      signal?.throwIfAborted();
      const out = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal: signal },
      );
      if (!Number.isSafeInteger(out.ContentLength) || out.ContentLength === undefined || out.ContentLength < 0) {
        throw new Error('Object HEAD response is missing a valid content length');
      }
      return {
        contentLength: out.ContentLength,
        etag: (out.ETag ?? '').replace(/"/g, ''),
      };
    } catch (error: unknown) {
      const e = error as {
        name?: string;
        $metadata?: { httpStatusCode?: number };
      };
      if (
        e?.$metadata?.httpStatusCode === 404 ||
        e?.name === 'NotFound' ||
        e?.name === 'NoSuchKey'
      ) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Session 8.1 Track B — initiate a multipart upload at `key`. Returns
   * the S3-issued `uploadId`; the caller persists it on the row and
   * passes it back on every subsequent part / complete / abort call.
   */
  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const out = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!out.UploadId) {
      throw new Error(
        'Object storage did not return a multipart upload identifier',
      );
    }
    this.logger.log(
      'Multipart upload created',
    );
    return out.UploadId;
  }

  /**
   * Session 8.1 Track B — sign a single `UploadPart` PUT URL. The
   * caller PUTs the part's bytes to the returned URL and captures the
   * `ETag` response header from the PUT.
   *
   * `ttlSeconds` defaults to 1 hour to match the single-PUT presign;
   * the browser uploader is expected to start every part inside that
   * window, but each part's PUT body itself can run longer (the TTL
   * caps the start of the request, not its duration).
   */
  async getPresignedPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    ttlSeconds = 3600,
  ): Promise<string> {
    return getSignedUrl(
      this.signingClient,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: ttlSeconds },
    );
  }

  /**
   * Session 8.1 Track B — finalise an in-progress multipart upload.
   * S3 merges the listed parts (in `partNumber` order) into a single
   * object at `key`. The ETag we receive on the response is the
   * composite-object MD5; we currently discard it because the caller
   * (`PreviewRecordingsService`) verifies the assembled size via
   * `headObject` before flipping the row to `processing`.
   */
  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>,
  ): Promise<void> {
    if (parts.length === 0) {
      throw new Error(
        'Multipart completion requires at least one part',
      );
    }
    // S3 requires parts in ascending PartNumber order. Sort defensively
    // — the caller already does, but the cost is negligible and a stale
    // client could send out-of-order parts.
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: sorted.map((p) => ({
            PartNumber: p.partNumber,
            ETag: p.etag,
          })),
        },
      }),
    );
    this.logger.log(
      'Multipart upload completed (' + String(sorted.length) + ' parts)',
    );
  }

  /**
   * Session 8.1 Track B — abort an in-progress multipart upload. S3
   * releases every part buffered so far. The call is idempotent on the
   * server — re-aborting a stale upload id returns 204, so we tolerate
   * "NoSuchUpload" without re-throwing.
   */
  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
      this.logger.log(
        'Multipart upload aborted',
      );
    } catch (error: unknown) {
      const e = error as {
        name?: string;
        $metadata?: { httpStatusCode?: number };
      };
      if (
        e?.$metadata?.httpStatusCode === 404 ||
        e?.name === 'NoSuchUpload'
      ) {
        this.logger.log(
          'Multipart upload abort confirmed already absent',
        );
        return;
      }
      throw error;
    }
  }

  private publicUrlFor(key: string): string {
    if (this.cdnUrl) {
      return this.cdnUrl.replace(/\/$/, '') + '/' + key;
    }
    // Prefer publicEndpoint over endpoint — they differ in docker-compose
    // dev (browser cannot reach the internal `minio:9000` hostname).
    const browserEndpoint = this.publicEndpoint ?? this.endpoint;
    if (browserEndpoint) {
      return (
        browserEndpoint.replace(/\/$/, '') +
        '/' +
        this.bucket +
        '/' +
        key
      );
    }
    // AWS virtual-host style (bucket.s3.region.amazonaws.com)
    return 'https://' + this.bucket + '.s3.amazonaws.com/' + key;
  }
}
