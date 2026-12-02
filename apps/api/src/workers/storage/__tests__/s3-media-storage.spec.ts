import 'reflect-metadata';
import { S3Client, PutObjectCommand, DeleteObjectCommand, HeadObjectCommand, CopyObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { Readable, PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import type { EnvConfig } from '../../../config/app.config';
import { S3MediaStorage } from '../s3-media-storage';

function storage(overrides: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    STORAGE_ENDPOINT: 'http://127.0.0.1:9000', STORAGE_PUBLIC_ENDPOINT: 'http://127.0.0.1:9000',
    STORAGE_BUCKET: 'fixture', STORAGE_REGION: 'us-east-1', STORAGE_DRIVER: 'minio',
    STORAGE_ACCESS_KEY: 'fixture-no-authority', STORAGE_SECRET_KEY: 'fixture-no-authority',
    ...overrides,
  };
  const config = { get: (key: string) => values[key] } as unknown as ConfigService<EnvConfig, true>;
  return new S3MediaStorage(config);
}

afterEach(() => jest.restoreAllMocks());

describe('S3MediaStorage bounded widget/cleanup adapter', () => {
  it.each([
    { driver: 's3', explicit: true, host: 'storage.example.invalid', pathname: '/fixture/folder/a%20b.bin' },
    { driver: 'minio', explicit: false, host: 'fixture.storage.example.invalid', pathname: '/folder/a%20b.bin' },
    { driver: 'minio', explicit: undefined, host: 'storage.example.invalid', pathname: '/fixture/folder/a%20b.bin' },
    { driver: 's3', explicit: undefined, host: 'fixture.storage.example.invalid', pathname: '/folder/a%20b.bin' },
  ])('uses the explicit provider addressing in the browser signer: $driver/$explicit', async ({ driver, explicit, host, pathname }) => {
    const value = storage({ STORAGE_DRIVER: driver, STORAGE_FORCE_PATH_STYLE: explicit, STORAGE_ENDPOINT: 'https://storage.example.invalid', STORAGE_PUBLIC_ENDPOINT: 'https://storage.example.invalid' });
    const url = new URL(await value.getPresignedUploadUrl('folder/a b.bin', 'application/octet-stream', 4, 60));
    expect(url.hostname).toBe(host);
    expect(url.pathname).toBe(pathname);
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('content-type');
  });
  it('verifies a protected destination with one GET and no storage write', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send').mockImplementation((async () => ({ Body: Readable.from([Buffer.from('abc')]), ContentLength: 3, ContentType: 'video/webm' })) as typeof S3Client.prototype.send);
    await expect(storage().verifyObjectDigest('protected/fixture/source', 'video/webm', 3, new AbortController().signal)).resolves.toEqual({ sha256: createHash('sha256').update('abc').digest('hex'), contentLength: 3 });
    expect(send.mock.calls.map(call => call[0].constructor)).toEqual([GetObjectCommand]);
  });
  it('uses one copy attempt then hashes bounded destination bytes with canonical metadata', async () => {
    const bytes = Buffer.from('private source');
    const dispatch = async function(this: S3Client, command: unknown) {
      expect(await this.config.maxAttempts()).toBe(1);
      if (command instanceof CopyObjectCommand) {
        expect(command.input.CopySource).toBe('fixture/raw/a%20b.webm');
        expect(command.input.MetadataDirective).toBe('REPLACE');
        return { CopyObjectResult: { ETag: 'opaque-not-a-sha' } };
      }
      if (command instanceof GetObjectCommand) {
        expect(command.input.Key).toBe('protected/fixture/source');
        return { Body: Readable.from([bytes.subarray(0, 3), bytes.subarray(3)]), ContentLength: bytes.length, ContentType: 'video/webm' };
      }
      throw new Error('Unexpected command');
    };
    const send = jest.spyOn(S3Client.prototype, 'send').mockImplementation(dispatch as typeof S3Client.prototype.send);
    const signal = new AbortController().signal;
    await expect(storage().copyObjectVerified('raw/a b.webm', 'protected/fixture/source', 'video/webm', bytes.length, signal))
      .resolves.toEqual({ sha256: createHash('sha256').update(bytes).digest('hex'), contentLength: bytes.length });
    expect(send.mock.calls.map(call => call[0].constructor)).toEqual([CopyObjectCommand, GetObjectCommand]);
    for (const call of send.mock.calls) expect(call[1]).toEqual({ abortSignal: signal });
  });

  it.each([
    { chunks: [Buffer.from('abcd')], length: 3, type: 'video/webm' },
    { chunks: [Buffer.from('a')], length: 3, type: 'video/webm' },
    { chunks: [Buffer.from('abc')], length: 4, type: 'video/webm' },
    { chunks: [Buffer.from('abc')], length: 3, type: 'text/plain' },
  ])('refuses oversized, incomplete or wrong-metadata destination readback: %j', async fixture => {
    const body = Readable.from(fixture.chunks);
    jest.spyOn(S3Client.prototype, 'send')
      .mockImplementationOnce((async () => ({ CopyObjectResult: { ETag: 'copy' } })) as typeof S3Client.prototype.send)
      .mockImplementationOnce((async () => ({ Body: body, ContentLength: fixture.length, ContentType: fixture.type })) as typeof S3Client.prototype.send);
    await expect(storage().copyObjectVerified('raw/a', 'protected/a', 'video/webm', 3, new AbortController().signal)).rejects.toThrow('outcome is unavailable');
    expect(body.destroyed).toBe(true);
  });

  it('destroys a stalled destination stream when the deadline expires', async () => {
    const body = new PassThrough();
    jest.spyOn(S3Client.prototype, 'send')
      .mockImplementationOnce((async () => ({ CopyObjectResult: { ETag: 'copy' } })) as typeof S3Client.prototype.send)
      .mockImplementationOnce((async () => ({ Body: body, ContentLength: 3, ContentType: 'video/webm' })) as typeof S3Client.prototype.send);
    await expect(storage().copyObjectVerified('raw/a', 'protected/a', 'video/webm', 3, AbortSignal.timeout(30))).rejects.toThrow('outcome is unavailable');
    expect(body.destroyed).toBe(true);
  });

  it('does not read or retry after unconfirmed copy and keeps provider diagnostics private', async () => {
    const marker = 'synthetic_private_provider_key_and_content';
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const send = jest.spyOn(S3Client.prototype, 'send').mockImplementation((async () => { throw new Error(marker); }) as typeof S3Client.prototype.send);
    await expect(storage().copyObjectVerified(marker, 'protected/a', 'video/webm', 3, new AbortController().signal)).rejects.not.toThrow(marker);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain(marker);
  });

  it('does not dispatch an already cancelled copy', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send');
    const controller = new AbortController(); controller.abort();
    await expect(storage().copyObjectVerified('raw/a', 'protected/a', 'video/webm', 3, controller.signal)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps keys, URLs, MIME and multipart identifiers out of mutation logs', async () => {
    const marker = 'synthetic_private_filename@example.invalid';
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const send = jest.spyOn(S3Client.prototype, 'send').mockImplementation(
      (() => Promise.resolve({ UploadId: marker })) as typeof S3Client.prototype.send,
    );
    const service = storage();
    await service.putObject(marker, Buffer.from('abc'), marker, 3, new AbortController().signal);
    await service.deleteObject(marker);
    await expect(service.createMultipartUpload(marker, marker)).resolves.toBe(marker);
    await service.completeMultipartUpload(marker, marker, [{ partNumber: 1, etag: marker }]);
    await service.abortMultipartUpload(marker, marker);
    send.mockImplementationOnce((() => Promise.reject({ name: 'NoSuchUpload', message: marker })) as typeof S3Client.prototype.send);
    await service.abortMultipartUpload(marker, marker);
    expect(log).toHaveBeenCalledTimes(6);
    expect(JSON.stringify(log.mock.calls)).not.toContain(marker);
    await expect(service.completeMultipartUpload(marker, marker, [])).rejects.not.toThrow(marker);
  });

  it('logs an independent stream failure while preserving the original provider error', async () => {
    const marker = 'synthetic_private_signed_url_and_content';
    const error = Object.assign(new Error(marker), { cause: new Error(marker) });
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(S3Client.prototype, 'send').mockImplementation((() => Promise.reject(error)) as typeof S3Client.prototype.send);
    await expect(storage().putObjectStream(marker, Buffer.from('abc'), marker)).rejects.toBe(error);
    expect(log).toHaveBeenCalledWith('Object stream upload failed', expect.stringContaining('Object stream upload failed'));
    expect(JSON.stringify(log.mock.calls)).not.toContain(marker);
  });

  it('signs the canonical upload MIME and exact bytes without a placeholder checksum', async () => {
    const url = new URL(await storage().getPresignedUploadUrl('org/fixture/a', 'audio/mpeg', 123, 60));
    expect(url.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toEqual(['content-length', 'content-type', 'host']);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('60');
    expect([...url.searchParams.keys()].some((key) => key.toLowerCase().startsWith('x-amz-checksum-'))).toBe(false);
  });

  it('still signs MIME when exact size is unknown and keeps download URLs header-independent', async () => {
    const service = storage();
    const put = new URL(await service.getPresignedUploadUrl('org/fixture/a', 'image/jpeg', undefined, 60));
    expect(put.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toEqual(['content-type', 'host']);
    const get = new URL(await service.getPresignedUrl('org/fixture/a', 60));
    expect(get.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
  });

  it('forwards abort signals for a buffered PUT, DELETE and HEAD', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send').mockImplementation(
      (() => Promise.resolve({ ContentLength: 3, ETag: 'fixture' })) as typeof S3Client.prototype.send,
    );
    const service = storage(); const signal = new AbortController().signal;
    await service.putObject('org/fixture/a', Buffer.from('abc'), 'text/plain', 3, signal);
    await service.deleteObject('org/fixture/a', signal);
    await expect(service.headObject('org/fixture/a', signal)).resolves.toEqual({ contentLength: 3, etag: 'fixture' });
    expect(send.mock.calls.map((call) => call[0].constructor)).toEqual([PutObjectCommand, DeleteObjectCommand, HeadObjectCommand]);
    for (const call of send.mock.calls) expect(call[1]).toEqual({ abortSignal: signal });
  });

  it('does not dispatch an already cancelled PUT', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send');
    const controller = new AbortController(); controller.abort();
    await expect(storage().putObject('org/fixture/a', Buffer.from('abc'), 'text/plain', 3, controller.signal)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps missing HEAD size unknown instead of reporting a zero-byte object', async () => {
    jest.spyOn(S3Client.prototype, 'send').mockImplementation((() => Promise.resolve({})) as typeof S3Client.prototype.send);
    await expect(storage().headObject('org/fixture/a')).rejects.toThrow(/valid content length/);
  });

  it('distinguishes confirmed absence from forbidden inventory', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send');
    send.mockImplementationOnce((() => Promise.reject(Object.assign(new Error('missing'), { $metadata: { httpStatusCode: 404 } }))) as typeof S3Client.prototype.send);
    await expect(storage().headObject('org/fixture/a')).resolves.toBeNull();
    send.mockImplementationOnce((() => Promise.reject(Object.assign(new Error('forbidden'), { $metadata: { httpStatusCode: 403 } }))) as typeof S3Client.prototype.send);
    await expect(storage().headObject('org/fixture/a')).rejects.toThrow('forbidden');
  });
});
