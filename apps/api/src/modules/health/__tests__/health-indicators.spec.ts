import 'reflect-metadata';
import { HealthCheckError } from '@nestjs/terminus';
import type { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { RedisHealthIndicator } from '../indicators/redis.health';
import { StorageHealthIndicator } from '../indicators/storage.health';
import type { EnvConfig } from '../../../config/app.config';

/**
 * Source-level regression for the P3 /health leak: the custom indicators must
 * emit liveness ONLY — never the bucket name, ping response, or the raw
 * driver/S3 error (which carry internal host/port). Verified at the indicator
 * boundary; the interceptor then reduces the aggregate body identically.
 */
describe('RedisHealthIndicator', () => {
  it('reports up with no ping-response extra', async () => {
    const redis = { ping: async (): Promise<string> => 'PONG' } as unknown as Redis;
    const indicator = new RedisHealthIndicator(redis);

    const result = await indicator.pingCheck('redis');

    expect(result).toEqual({ redis: { status: 'up' } });
    expect(JSON.stringify(result)).not.toContain('PONG');
  });

  it('throws down with no raw ioredis error (no host leak)', async () => {
    const redis = {
      ping: async (): Promise<string> => {
        throw new Error('connect ECONNREFUSED 10.10.0.9:6379');
      },
    } as unknown as Redis;
    const indicator = new RedisHealthIndicator(redis);

    let caught: unknown;
    try {
      await indicator.pingCheck('redis');
    } catch (error: unknown) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(HealthCheckError);
    const causes = (caught as HealthCheckError).causes;
    expect(causes).toEqual({ redis: { status: 'down' } });
    const json = JSON.stringify(causes);
    expect(json).not.toContain('10.10.0.9');
    expect(json).not.toContain('ECONNREFUSED');
  });
});

describe('StorageHealthIndicator', () => {
  const BUCKET = 'super-secret-bucket';

  function makeConfig(): ConfigService<EnvConfig, true> {
    const values: Record<string, string> = {
      STORAGE_ENDPOINT: '',
      STORAGE_DRIVER: 'minio',
      STORAGE_BUCKET: BUCKET,
      STORAGE_REGION: 'us-east-1',
      STORAGE_ACCESS_KEY: 'ak',
      STORAGE_SECRET_KEY: 'sk',
    };
    return {
      get: (key: string): string => values[key] ?? '',
    } as unknown as ConfigService<EnvConfig, true>;
  }

  /** Reach the private S3 client to stub `send` without touching the network. */
  function stubSend(
    indicator: StorageHealthIndicator,
    send: (command: unknown) => Promise<unknown>,
  ): void {
    (indicator as unknown as {
      client: { send: (command: unknown) => Promise<unknown> };
    }).client.send = send;
  }

  it('reports up with no bucket name in the body', async () => {
    const indicator = new StorageHealthIndicator(makeConfig());
    stubSend(indicator, async () => ({}));

    const result = await indicator.pingCheck('storage');

    expect(result).toEqual({ storage: { status: 'up' } });
    expect(JSON.stringify(result)).not.toContain(BUCKET);
  });

  it('throws down with neither the bucket name nor the raw S3 error', async () => {
    const indicator = new StorageHealthIndicator(makeConfig());
    stubSend(indicator, async () => {
      throw new Error('endpoint 10.10.0.5:9000 unreachable');
    });

    let caught: unknown;
    try {
      await indicator.pingCheck('storage');
    } catch (error: unknown) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(HealthCheckError);
    const causes = (caught as HealthCheckError).causes;
    expect(causes).toEqual({ storage: { status: 'down' } });
    const json = JSON.stringify(causes);
    expect(json).not.toContain(BUCKET);
    expect(json).not.toContain('10.10.0.5');
  });
});
