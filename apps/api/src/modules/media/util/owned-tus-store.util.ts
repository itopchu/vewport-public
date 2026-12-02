import { createRequire } from 'node:module';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import type { Options } from '@tus/s3-store' with { 'resolution-mode': 'import' };
import type { Upload } from '@tus/utils' with { 'resolution-mode': 'import' };
import { MAX_DIRECT_UPLOAD_BYTES, MEDIA_UPLOAD_PART_BYTES } from '@vewport/shared-types';
import { boundedObjectDigest } from '../../../common/util/bounded-object-digest.util';

const requireNative = createRequire(__filename);
export const OWNED_TUS_PART_BYTES = MEDIA_UPLOAD_PART_BYTES;

/** Physical source plus one bounded incomplete-tail overlap and metadata reserve. */
export function transportReservationBytes(expectedBytes: number, metadataBytes: number): number {
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > MAX_DIRECT_UPLOAD_BYTES
    || !Number.isSafeInteger(metadataBytes) || metadataBytes < 8192 || metadataBytes > 1_048_576) throw new Error('Upload transport budget is invalid');
  return expectedBytes + Math.min(expectedBytes, OWNED_TUS_PART_BYTES) + metadataBytes;
}

/** Fixed multipart boundaries avoid incomplete-tail files and prohibit offset rewrites. */
export function transportChunkBytes(expectedBytes: number, offset: number): number {
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > MAX_DIRECT_UPLOAD_BYTES
    || !Number.isSafeInteger(offset) || offset < 0 || offset >= expectedBytes || offset % OWNED_TUS_PART_BYTES !== 0) throw new Error('Upload chunk boundary is invalid');
  return Math.min(OWNED_TUS_PART_BYTES, expectedBytes - offset);
}

export interface OwnedTusCreateStore {
  create(key: string, bytes: number, mimeType: string): Promise<void>;
  inspectEmpty(key: string, bytes: number, mimeType: string, uploadId: string): Promise<void>;
  appendChunk(key: string, bytes: number, mimeType: string, uploadId: string, offset: number, previousETag: string | null, body: Buffer): Promise<string>;
  complete(key: string, bytes: number, mimeType: string, uploadId: string, lastETag: string, onCompleted: (identity: OwnedMultipartCompletion) => Promise<void>): Promise<OwnedObjectDigest>;
  verifyCompleted(key: string, bytes: number, mimeType: string, identity: OwnedMultipartCompletion): Promise<OwnedObjectDigest>;
  retireQuiescent(key: string, bytes: number, mimeType: string, uploadId: string, completed: (OwnedMultipartCompletion & { sha256: string }) | null): Promise<void>;
  close(): void;
}
export interface OwnedMultipartCompletion { etag: string; versionId: string | null }
export interface OwnedObjectDigest { sha256: string; contentLength: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function missingObject(error: unknown): boolean {
  return isRecord(error) && ['NotFound', 'NoSuchKey'].includes(String(error.name))
    && isRecord(error.$metadata) && error.$metadata.httpStatusCode === 404;
}

function missingMultipart(error: unknown): boolean {
  return isRecord(error) && error.name === 'NoSuchUpload'
    && isRecord(error.$metadata) && error.$metadata.httpStatusCode === 404;
}

/** Lazy native ESM loading keeps the Nest CommonJS and Jest module boundaries intact. */
export function createOwnedTusStore(s3: Options['s3ClientConfig'], signal: AbortSignal, onMultipartCreated: (uploadId: string) => Promise<void>, maxResponseBytes: number): OwnedTusCreateStore {
  transportReservationBytes(1, maxResponseBytes);
  const library = requireNative('@tus/s3-store') as typeof import('@tus/s3-store', { with: { 'resolution-mode': 'import' } });
  const utils = requireNative('@tus/utils') as typeof import('@tus/utils', { with: { 'resolution-mode': 'import' } });
  class OwnedStore extends library.S3Store {
    private controlBudget = maxResponseBytes;
    private verification: { bytes: number; mimeType: string } | null = null;
    constructor() {
      super({ s3ClientConfig: { ...s3, maxAttempts: 1 }, partSize: OWNED_TUS_PART_BYTES,
        minPartSize: OWNED_TUS_PART_BYTES, maxConcurrentPartUploads: 1, useTags: false });
      // One short-lived store per owned operation: no cross-request in-memory
      // metadata cache or hidden creation retry. Origin remains the next reader's source.
      const handler = this.client.config.requestHandler;
      const handle = handler.handle.bind(handler);
      let receivedBytes = 0;
      handler.handle = async (request, options) => {
        if (signal.aborted) throw new Error('Upload storage deadline reached');
        const verification = this.verification;
        const result = await handle(request, { ...options, abortSignal: signal });
        const rawObject = verification !== null && result.response.statusCode === 200
          && result.response.headers['content-type'] === verification.mimeType
          && Number(result.response.headers['content-length']) === verification.bytes;
        let responseBytes = 0;
        const controlBudget = this.controlBudget;
        const body: unknown = result.response.body;
        if (body instanceof Readable) {
          if (signal.aborted) { body.destroy(); throw new Error('Upload storage deadline reached'); }
          const limited = new Transform({
            transform(chunk: unknown, _encoding: BufferEncoding, callback: TransformCallback): void {
              if (!Buffer.isBuffer(chunk)) { callback(new Error('Upload storage response is invalid')); return; }
              responseBytes += chunk.length;
              if (!rawObject) receivedBytes += chunk.length;
              if (responseBytes > (rawObject ? verification?.bytes ?? 0 : maxResponseBytes)
                || (!rawObject && receivedBytes > controlBudget)) { callback(new Error('Upload storage response budget reached')); return; }
              callback(null, chunk);
            },
          });
          body.once('error', (error: Error) => limited.destroy(error));
          limited.once('error', () => { body.destroy(); });
          limited.once('close', () => { if (!body.readableEnded) body.destroy(); });
          const abort = (): void => { limited.destroy(new Error('Upload storage deadline reached')); body.destroy(); };
          const detach = (): void => { signal.removeEventListener('abort', abort); };
          signal.addEventListener('abort', abort, { once: true });
          limited.once('end', detach); limited.once('close', detach);
          result.response.body = body.pipe(limited);
        }
        return result;
      };
    }
    protected override async saveMetadata(upload: Upload, uploadId: string): Promise<void> {
      if (typeof uploadId !== 'string' || uploadId.length < 1 || uploadId.length > 2048 || /\p{Cc}/u.test(uploadId)) throw new Error('Upload provider identity is unavailable');
      // Positive MPU acknowledgement is attached before the second storage side
      // effect. Failure must retain the known prefix/hold, never call create again.
      await onMultipartCreated(uploadId);
      if (signal.aborted) throw new Error('Upload storage deadline reached');
      await super.saveMetadata(upload, uploadId);
    }
    async createOwned(key: string, bytes: number, mimeType: string): Promise<void> {
      if (signal.aborted) throw new Error('Upload storage deadline reached');
      const result = await this.create(new utils.Upload({ id: key, size: bytes, offset: 0, metadata: { contentType: mimeType } }));
      if (result.id !== key || result.size !== bytes || result.storage?.path !== key) throw new Error('Upload provider acknowledgement did not match');
    }
    /** Positive empty-MPU proof only. Never use upstream getUpload's missing-MPU completion inference. */
    async inspectEmptyOwned(key: string, bytes: number, mimeType: string, uploadId: string): Promise<void> {
      await this.inspectOffsetOwned(key, bytes, mimeType, uploadId, 0, null);
    }
    private async inspectMetadataOwned(key: string, bytes: number, mimeType: string, uploadId: string): Promise<void> {
      transportReservationBytes(bytes, maxResponseBytes);
      if (!uploadId || uploadId.length > 2048 || /\p{Cc}/u.test(uploadId) || signal.aborted) throw new Error('Upload inspection identity is unavailable');
      const info = await this.client.getObject({ Bucket: this.bucket, Key: this.infoKey(key) });
      if (info.Metadata?.['upload-id'] !== uploadId || info.Metadata?.['tus-version'] !== '1.0.0'
        || !(info.Body instanceof Readable) || (info.ContentLength !== undefined && (!Number.isSafeInteger(info.ContentLength) || info.ContentLength > maxResponseBytes))) {
        if (info.Body instanceof Readable) info.Body.destroy();
        throw new Error('Upload metadata identity is unconfirmed');
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const raw of info.Body) {
        const chunk: unknown = raw;
        if (!Buffer.isBuffer(chunk)) throw new Error('Upload metadata body is unavailable');
        size += chunk.length;
        if (size > maxResponseBytes) { info.Body.destroy(); throw new Error('Upload metadata budget reached'); }
        chunks.push(chunk);
      }
      if (info.ContentLength !== undefined && size !== info.ContentLength) throw new Error('Upload metadata length is unconfirmed');
      const file: unknown = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
      if (!isRecord(file) || file.id !== key || file.size !== bytes || file.offset !== 0
        || !isRecord(file.metadata) || file.metadata.contentType !== mimeType
        || !isRecord(file.storage) || file.storage.type !== 's3' || file.storage.path !== key || file.storage.bucket !== this.bucket
        || typeof file.creation_date !== 'string' || !Number.isFinite(Date.parse(file.creation_date))) throw new Error('Upload metadata does not match its owner');
    }
    private async inspectOffsetOwned(key: string, bytes: number, mimeType: string, uploadId: string, offset: number, previousETag: string | null): Promise<void> {
      await this.inspectMetadataOwned(key, bytes, mimeType, uploadId);
      const previousPart = offset / OWNED_TUS_PART_BYTES;
      const parts = await this.client.listParts({ Bucket: this.bucket, Key: key, UploadId: uploadId,
        MaxParts: previousPart === 0 ? 1 : 2, ...(previousPart > 0 ? { PartNumberMarker: String(previousPart - 1) } : {}) });
      if (parts.Bucket !== this.bucket || parts.Key !== key || parts.UploadId !== uploadId || parts.IsTruncated !== false
        || (previousPart === 0 ? (parts.Parts?.length ?? 0) !== 0
          : parts.Parts?.length !== 1 || parts.Parts[0]?.PartNumber !== previousPart
            || parts.Parts[0]?.Size !== OWNED_TUS_PART_BYTES || parts.Parts[0]?.ETag !== previousETag)) throw new Error('Multipart offset is unconfirmed');
      await this.inspectNoObjectsOwned(key);
    }
    private async inspectNoObjectsOwned(key: string): Promise<void> {
      for (const objectKey of [key, this.partKey(key, true)]) {
        try {
          await this.client.headObject({ Bucket: this.bucket, Key: objectKey });
          throw new Error('Upload creation has unexpected physical bytes');
        } catch (error: unknown) {
          if (!missingObject(error)) throw error;
        }
      }
      if (signal.aborted) throw new Error('Upload storage deadline reached');
    }
    /** Caller supplies a committed durable writer fence and a bounded immutable body. No splitter/temp files. */
    async appendChunkOwned(key: string, bytes: number, mimeType: string, uploadId: string, offset: number, previousETag: string | null, body: Buffer): Promise<string> {
      if (!Buffer.isBuffer(body) || body.length !== transportChunkBytes(bytes, offset)
        || (offset === 0 ? previousETag !== null : !previousETag)) throw new Error('Upload chunk identity is invalid');
      await this.inspectOffsetOwned(key, bytes, mimeType, uploadId, offset, previousETag);
      const etag = await this.uploadPart({ 'upload-id': uploadId, 'tus-version': '1.0.0',
        file: new utils.Upload({ id: key, size: bytes, offset, metadata: { contentType: mimeType } }) }, body, offset / OWNED_TUS_PART_BYTES + 1);
      if (typeof etag !== 'string' || etag.length < 1 || etag.length > 1024 || /\p{Cc}/u.test(etag) || signal.aborted) throw new Error('Upload chunk acknowledgement is unavailable');
      return etag;
    }
    async verifyCompletedOwned(key: string, bytes: number, mimeType: string, identity: OwnedMultipartCompletion): Promise<OwnedObjectDigest> {
      transportReservationBytes(bytes, maxResponseBytes);
      if (!identity.etag || identity.etag.length > 1024 || /\p{Cc}/u.test(identity.etag)
        || (identity.versionId !== null && (!identity.versionId || identity.versionId.length > 2048 || /\p{Cc}/u.test(identity.versionId)))) throw new Error('Completed upload identity is invalid');
      this.verification = { bytes, mimeType };
      const object = await this.client.getObject({ Bucket: this.bucket, Key: key, IfMatch: identity.etag,
        ...(identity.versionId !== null ? { VersionId: identity.versionId } : {}) }).finally(() => { this.verification = null; });
      if (!(object.Body instanceof Readable)) throw new Error('Completed upload stream is unavailable');
      try {
        if (object.$metadata.httpStatusCode !== 200 || object.ETag !== identity.etag || object.ContentLength !== bytes || object.ContentType !== mimeType
          || object.ContentRange !== undefined || object.ContentEncoding !== undefined
          || (identity.versionId !== null && object.VersionId !== identity.versionId)) throw new Error('Completed upload identity changed');
        return await boundedObjectDigest(object.Body, bytes, signal);
      } finally { object.Body.destroy(); }
    }
    /** Caller proved durable cancellation and positive ACKs for every admitted writer/copy. Never a timeout fence. */
    async retireQuiescentOwned(key: string, bytes: number, mimeType: string, uploadId: string, completed: (OwnedMultipartCompletion & { sha256: string }) | null): Promise<void> {
      this.controlBudget = maxResponseBytes * 6;
      const versioning = await this.client.getBucketVersioning({ Bucket: this.bucket });
      if (versioning.$metadata.httpStatusCode !== 200 || versioning.Status !== undefined || versioning.MFADelete !== undefined) {
        throw new Error('Cancelled upload cleanup requires a confirmed unversioned bucket');
      }
      await this.inspectMetadataOwned(key, bytes, mimeType, uploadId);
      if (completed !== null) {
        const digest = await this.verifyCompletedOwned(key, bytes, mimeType, completed);
        if (digest.sha256 !== completed.sha256) throw new Error('Cancelled completed bytes changed');
        try {
          await this.client.headObject({ Bucket: this.bucket, Key: this.partKey(key, true) });
          throw new Error('Cancelled upload has an unexpected tail');
        } catch (error: unknown) { if (!missingObject(error)) throw error; }
      } else {
        await this.inspectNoObjectsOwned(key);
        try {
          const aborted = await this.client.abortMultipartUpload({ Bucket: this.bucket, Key: key, UploadId: uploadId });
          if (aborted.$metadata.httpStatusCode !== 204) throw new Error('Multipart retirement acknowledgement is unavailable');
        } catch (error: unknown) {
          // A lost prior abort reply is recoverable only under the same permanent
          // SQL fence and quiescent operation identities. Absence is checked below.
          if (!missingMultipart(error)) throw error;
        }
        await this.inspectNoObjectsOwned(key);
      }
      try {
        await this.client.listParts({ Bucket: this.bucket, Key: key, UploadId: uploadId, MaxParts: 1 });
        throw new Error('Cancelled multipart identity remains open');
      } catch (error: unknown) { if (!missingMultipart(error)) throw error; }
      if (signal.aborted) throw new Error('Upload retirement deadline reached');
      // Objects remain owned and charged. Only the subsequent SQL handoff may
      // authorize the existing cleanup journal to delete source/metadata/tail.
    }
    async completeOwned(key: string, bytes: number, mimeType: string, uploadId: string, lastETag: string, onCompleted: (identity: OwnedMultipartCompletion) => Promise<void>): Promise<OwnedObjectDigest> {
      transportReservationBytes(bytes, maxResponseBytes);
      const count = Math.ceil(bytes / OWNED_TUS_PART_BYTES);
      this.controlBudget = maxResponseBytes * (Math.ceil(count / 16) + 3);
      // Reuse strict creation metadata/source/tail inspection, without inferring missing-MPU completion.
      await this.inspectMetadataOwned(key, bytes, mimeType, uploadId);
      await this.inspectNoObjectsOwned(key);
      const parts: Array<{ PartNumber: number; ETag: string }> = [];
      while (parts.length < count) {
        const page = await this.client.listParts({ Bucket: this.bucket, Key: key, UploadId: uploadId, MaxParts: 16,
          ...(parts.length > 0 ? { PartNumberMarker: String(parts.length) } : {}) });
        const values = page.Parts;
        if (page.Bucket !== this.bucket || page.Key !== key || page.UploadId !== uploadId || !values?.length || values.length > 16) throw new Error('Upload part inventory is unavailable');
        for (const part of values) {
          const number = parts.length + 1;
          if (number > count || part.PartNumber !== number || part.Size !== Math.min(OWNED_TUS_PART_BYTES, bytes - (number - 1) * OWNED_TUS_PART_BYTES)
            || typeof part.ETag !== 'string' || !part.ETag || part.ETag.length > 1024 || /\p{Cc}/u.test(part.ETag)) throw new Error('Upload part inventory changed');
          parts.push({ PartNumber: number, ETag: part.ETag });
        }
        if (parts.length === count ? page.IsTruncated !== false : page.IsTruncated !== true || Number(page.NextPartNumberMarker) !== parts.length) throw new Error('Upload part inventory boundary changed');
      }
      if (parts.at(-1)?.ETag !== lastETag || signal.aborted) throw new Error('Upload final part identity changed');
      const completed = await this.client.completeMultipartUpload({ Bucket: this.bucket, Key: key, UploadId: uploadId, MultipartUpload: { Parts: parts } });
      if (completed.Bucket !== this.bucket || completed.Key !== key || typeof completed.ETag !== 'string' || !completed.ETag
        || completed.ETag.length > 1024 || /\p{Cc}/u.test(completed.ETag) || signal.aborted) throw new Error('Upload completion acknowledgement is unavailable');
      const identity = { etag: completed.ETag, versionId: completed.VersionId ?? null };
      await onCompleted(identity);
      if (signal.aborted) throw new Error('Upload storage deadline reached');
      return this.verifyCompletedOwned(key, bytes, mimeType, identity);
    }
    closeOwned(): void { this.client.destroy(); }
  }
  const store = new OwnedStore();
  return { create: (key, bytes, mimeType) => store.createOwned(key, bytes, mimeType),
    inspectEmpty: (key, bytes, mimeType, uploadId) => store.inspectEmptyOwned(key, bytes, mimeType, uploadId),
    appendChunk: (key, bytes, mimeType, uploadId, offset, previousETag, body) => store.appendChunkOwned(key, bytes, mimeType, uploadId, offset, previousETag, body),
    complete: (key, bytes, mimeType, uploadId, lastETag, onCompleted) => store.completeOwned(key, bytes, mimeType, uploadId, lastETag, onCompleted),
    verifyCompleted: (key, bytes, mimeType, identity) => store.verifyCompletedOwned(key, bytes, mimeType, identity),
    retireQuiescent: (key, bytes, mimeType, uploadId, completed) => store.retireQuiescentOwned(key, bytes, mimeType, uploadId, completed),
    close: () => store.closeOwned() };
}
