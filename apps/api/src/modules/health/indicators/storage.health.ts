import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  HealthCheckError,
  HealthIndicator,
  HealthIndicatorResult,
} from '@nestjs/terminus';
import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import type { EnvConfig } from '../../../config/app.config';
import { s3PathStyle } from '../../../common/util/s3-path-style.util';

@Injectable()
export class StorageHealthIndicator extends HealthIndicator {
  private readonly logger = new Logger(StorageHealthIndicator.name);
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly timeout: number;

  constructor(config: ConfigService<EnvConfig, true>) {
    super();

    const endpoint = config.get('STORAGE_ENDPOINT', { infer: true });
    const driver = config.get('STORAGE_DRIVER', { infer: true });
    this.timeout = config.get('STORAGE_HEALTH_TIMEOUT_MS', { infer: true });

    this.bucket = config.get('STORAGE_BUCKET', { infer: true });
    this.client = new S3Client({
      region: config.get('STORAGE_REGION', { infer: true }),
      endpoint: endpoint && endpoint.length > 0 ? endpoint : undefined,
      forcePathStyle: s3PathStyle(config.get('STORAGE_FORCE_PATH_STYLE', { infer: true }), driver),
      maxAttempts: 1,
      requestHandler: { connectionTimeout: this.timeout, requestTimeout: this.timeout, throwOnRequestTimeout: true },
      credentials: {
        accessKeyId: config.get('STORAGE_ACCESS_KEY', { infer: true }),
        secretAccessKey: config.get('STORAGE_SECRET_KEY', { infer: true }),
      },
    });
  }

  async pingCheck(key: string): Promise<HealthIndicatorResult> {
    const signal = AbortSignal.timeout(this.timeout);
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }), { abortSignal: signal });
      // Public /health carries liveness ONLY — never the bucket name or the raw
      // S3 error (both leak operational detail to an unauthenticated caller).
      // Operators read the real cause from the server log.
      return this.getStatus(key, true);
    } catch {
      const failure = new Error(signal.aborted ? 'Storage readiness probe timed out' : 'Storage readiness probe failed');
      this.logger.error(failure.message, failure.stack);
      throw new HealthCheckError('Storage ping failed', this.getStatus(key, false));
    }
  }
}
