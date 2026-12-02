import 'reflect-metadata';
import { S3Client, HeadBucketCommand } from '@aws-sdk/client-s3';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import { StorageHealthIndicator } from '../indicators/storage.health';

function indicator(pathStyle: boolean, timeout = 100): StorageHealthIndicator {
  const values: Record<string, unknown> = { STORAGE_ENDPOINT: 'https://storage.example.invalid', STORAGE_DRIVER: 's3',
    STORAGE_FORCE_PATH_STYLE: pathStyle, STORAGE_HEALTH_TIMEOUT_MS: timeout, STORAGE_BUCKET: 'fixture',
    STORAGE_REGION: 'us-east-1', STORAGE_ACCESS_KEY: 'fixture', STORAGE_SECRET_KEY: 'fixture' };
  return new StorageHealthIndicator({ get: (key: string) => values[key] } as unknown as ConfigService<EnvConfig, true>);
}
afterEach(() => jest.restoreAllMocks());
describe('storage health provider boundary', () => {
  it.each([true, false])('uses explicit S3 addressing %s and one authenticated attempt', async pathStyle => {
    const send = jest.spyOn(S3Client.prototype, 'send').mockImplementation((async function(this: S3Client, command: unknown) {
      expect(this.config.forcePathStyle).toBe(pathStyle);
      expect(await this.config.maxAttempts()).toBe(1);
      expect(command).toBeInstanceOf(HeadBucketCommand);
      return {};
    }) as typeof S3Client.prototype.send);
    await expect(indicator(pathStyle).pingCheck('storage')).resolves.toEqual({ storage: { status: 'up' } });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ input: { Bucket: 'fixture' } }), { abortSignal: expect.any(AbortSignal) });
  });
  it('aborts a stalled provider at the configured deadline', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(S3Client.prototype, 'send').mockImplementation(((command: unknown, options: { abortSignal: AbortSignal }) => {
      expect(command).toBeInstanceOf(HeadBucketCommand);
      return new Promise((_resolve, reject) => options.abortSignal.addEventListener('abort', () => reject(new Error('Owned timeout fixture')), { once: true }));
    }) as typeof S3Client.prototype.send);
    const start = Date.now();
    await expect(indicator(true).pingCheck('storage')).rejects.toThrow('Storage ping failed');
    expect(Date.now() - start).toBeLessThan(1000);
  });
  it('omits provider diagnostics from both health output and server logs', async () => {
    const marker = 'owned_private_provider_response';
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(S3Client.prototype, 'send').mockImplementation((async () => { throw new Error(marker); }) as typeof S3Client.prototype.send);
    await expect(indicator(true).pingCheck('storage')).rejects.toThrow('Storage ping failed');
    expect(JSON.stringify(log.mock.calls)).not.toContain(marker);
    expect(log).toHaveBeenCalledWith('Storage readiness probe failed', expect.stringContaining('Storage readiness probe failed'));
  });
});
