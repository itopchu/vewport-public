import 'reflect-metadata';
import { ServiceUnavailableException } from '@nestjs/common';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import type { HealthCheckResult } from '@nestjs/terminus';
import { of, throwError, lastValueFrom } from 'rxjs';
import { HealthResponseInterceptor } from '../health-response.interceptor';

/**
 * Public /health must leak NO operational detail (P3). Terminus embeds
 * per-indicator extras — the custom storage indicator historically exposed the
 * bucket name + raw S3 error, and the built-in TypeOrm indicator embeds the pg
 * driver error (internal host:port) on failure. The interceptor reduces the
 * body to liveness-only on BOTH the healthy and the 503 failure path.
 */
const CONTEXT = {} as ExecutionContext;

function handlerOf(value: unknown): CallHandler {
  return { handle: () => of(value) } as unknown as CallHandler;
}

function handlerThrowing(error: unknown): CallHandler {
  return { handle: () => throwError(() => error) } as unknown as CallHandler;
}

describe('HealthResponseInterceptor', () => {
  const interceptor = new HealthResponseInterceptor();

  it('reduces a healthy result to liveness only — no bucket/response extras', async () => {
    const healthy = {
      status: 'ok',
      info: {
        database: { status: 'up' },
        storage: { status: 'up', bucket: 'super-secret-bucket' },
      },
      error: {},
      details: {
        database: { status: 'up' },
        redis: { status: 'up', response: 'PONG' },
        storage: { status: 'up', bucket: 'super-secret-bucket' },
      },
    } as unknown as HealthCheckResult;

    const body = await lastValueFrom(
      interceptor.intercept(CONTEXT, handlerOf(healthy)),
    );

    expect(body).toEqual({
      status: 'ok',
      checks: { database: 'up', redis: 'up', storage: 'up' },
    });
    const json = JSON.stringify(body);
    expect(json).not.toContain('bucket');
    expect(json).not.toContain('super-secret-bucket');
    expect(json).not.toContain('PONG');
  });

  it('preserves the 503 on failure and strips the pg host:port, bucket, and raw errors', async () => {
    const errorResult = {
      status: 'error',
      info: { redis: { status: 'up' } },
      error: {
        database: {
          status: 'down',
          message: 'connect ECONNREFUSED 10.10.0.5:5432',
        },
        storage: {
          status: 'down',
          bucket: 'super-secret-bucket',
          error: 'S3 timeout at minio:9000',
        },
      },
      details: {
        database: {
          status: 'down',
          message: 'connect ECONNREFUSED 10.10.0.5:5432',
        },
        redis: { status: 'up' },
        storage: {
          status: 'down',
          bucket: 'super-secret-bucket',
          error: 'S3 timeout at minio:9000',
        },
      },
    } as unknown as HealthCheckResult;

    let caught: unknown;
    try {
      await lastValueFrom(
        interceptor.intercept(
          CONTEXT,
          handlerThrowing(new ServiceUnavailableException(errorResult)),
        ),
      );
    } catch (error: unknown) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ServiceUnavailableException);
    const ex = caught as ServiceUnavailableException;
    expect(ex.getStatus()).toBe(503);

    const responseBody = ex.getResponse();
    expect(responseBody).toEqual({
      status: 'error',
      checks: { database: 'down', redis: 'up', storage: 'down' },
    });
    const json = JSON.stringify(responseBody);
    expect(json).not.toContain('10.10.0.5');
    expect(json).not.toContain('5432');
    expect(json).not.toContain('minio');
    expect(json).not.toContain('bucket');
    expect(json).not.toContain('ECONNREFUSED');
  });

  it('passes a non-Terminus error through unchanged', async () => {
    const err = new Error('boom');
    let caught: unknown;
    try {
      await lastValueFrom(
        interceptor.intercept(CONTEXT, handlerThrowing(err)),
      );
    } catch (error: unknown) {
      caught = error;
    }
    expect(caught).toBe(err);
  });
});
