import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { Request, Response } from 'express';
import { GlobalExceptionFilter } from '../global-exception.filter';
import { QueryFailedError } from 'typeorm';
import { captureException } from '../../../config/sentry';

jest.mock('../../../config/sentry', () => ({ captureException: jest.fn(async () => undefined) }));

describe('GlobalExceptionFilter', () => {
  afterEach(() => jest.restoreAllMocks());

  function respond(exception: unknown, route = '/example') {
    const json = jest.fn();
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json }) }),
        getRequest: () => ({ method: 'GET', route: { path: route } }),
      }),
    } as unknown as ArgumentsHost;
    new GlobalExceptionFilter().catch(exception, host);
    return json.mock.calls[0]?.[0] as { error: Record<string, unknown> };
  }

  it('genericizes arbitrary 5xx strings, messages, codes, details and custom fields', () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const secret = 'synthetic_private_server_detail';
    for (const exception of [
      new InternalServerErrorException(secret),
      new InternalServerErrorException({
        code: secret,
        message: secret,
        details: { query: secret },
        token: secret,
      }),
    ]) {
      expect(respond(exception)).toEqual({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' },
      });
    }
  });

  it('preserves validated quota and free-expiry fields consumed by dashboard guards', () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const quota = {
      code: 'PLAN_LIMIT_EXCEEDED',
      limit: 1,
      current: 1,
      plan: 'free',
      kind: 'screens',
      upgradePath: '/billing?suggested=starter',
    };
    expect(respond(new ForbiddenException({ ...quota, secret: 'discarded' })).error).toMatchObject(
      quota,
    );
    expect(
      respond(new ForbiddenException({ ...quota, secret: 'discarded' })).error,
    ).not.toHaveProperty('secret');
    const expiry = {
      code: 'FREE_PERIOD_EXPIRED',
      freeExpiresAt: '2026-11-02T00:00:00.000Z',
      upgradePath: '/billing',
    };
    expect(respond(new ForbiddenException(expiry)).error).toMatchObject(expiry);
  });

  it('refuses malformed quota fields and redirect destinations', () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const body = {
      code: 'PLAN_LIMIT_EXCEEDED',
      limit: 1,
      current: 1,
      plan: 'free',
      kind: 'screens',
      upgradePath: 'https://foreign.example/',
    };
    expect(respond(new ForbiddenException(body)).error).not.toHaveProperty('upgradePath');
    expect(
      respond(new ForbiddenException({ ...body, upgradePath: '/billing', current: NaN })).error,
    ).not.toHaveProperty('current');
  });

  it('preserves the explicit storage-inventory refusal without arbitrary 5xx detail', () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const response = respond(
      new ServiceUnavailableException({
        code: 'WIDGET_STORAGE_INVENTORY_PENDING',
        message: 'private',
        details: 'private',
      }),
    );
    expect(response.error.code).toBe('WIDGET_STORAGE_INVENTORY_PENDING');
    expect(JSON.stringify(response)).not.toContain('private');
  });

  it('retains only known public dependency statuses on failed health requests', () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const failure = new ServiceUnavailableException({
      status: 'error',
      checks: { database: 'up', redis: 'up', storage: 'down', privateHost: 'secret' },
      details: 'secret',
    });
    expect(respond(failure, '/health').error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Service is unavailable',
      status: 'error',
      checks: { database: 'up', redis: 'up', storage: 'down' },
    });
    expect(respond(failure, '/other').error).not.toHaveProperty('checks');
  });

  it('keeps raw driver errors, parameters, URLs and content out of diagnostics/reporting', async () => {
    const secret = 'synthetic_private_content_4ec345';
    const failure = new QueryFailedError(
      'INSERT INTO private VALUES ($1)',
      [secret],
      new Error(secret),
    );
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const json = jest.fn();
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json }) }),
        getRequest: () => ({
          method: 'GET',
          route: { path: '/download/:token' },
          url: '/download/' + secret + '?token=' + secret,
          originalUrl: '/' + secret,
          headers: { authorization: secret },
          body: { content: secret },
        }),
      }),
    } as unknown as ArgumentsHost;
    new GlobalExceptionFilter().catch(failure, host);
    await Promise.resolve();
    expect(error).toHaveBeenCalledWith(
      'GET /download/:token -> 500 INTERNAL_ERROR',
      expect.any(String),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
    const captured = jest.mocked(captureException).mock.calls.at(-1)?.[0];
    expect(captured).toBeInstanceOf(Error);
    expect(captured).not.toBe(failure);
    expect((captured as Error).message).toBe('Database request failed');
    expect((captured as Error).stack).not.toContain(secret);
    expect(captured).not.toHaveProperty('cause');
    expect(captured).not.toHaveProperty('query');
    expect(captured).not.toHaveProperty('parameters');
    expect(JSON.stringify(json.mock.calls)).not.toContain(secret);
  });

  it('logs status and the route template without reflecting custom HTTP messages or codes', () => {
    const secret = 'synthetic_private_http_detail';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json: jest.fn() }) }),
        getRequest: () => ({ method: 'POST', url: '/' + secret, route: { path: '/items/:id' } }),
      }),
    } as unknown as ArgumentsHost;
    new GlobalExceptionFilter().catch(
      new BadRequestException({ code: secret, message: secret }),
      host,
    );
    expect(warn).toHaveBeenCalledWith('POST /items/:id -> 400 BAD_REQUEST');
    expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
  });

  it('does not forward arbitrary HttpException body properties', () => {
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }) as unknown as Response,
        getRequest: () => ({ method: 'POST', url: '/test' }) as Request,
      }),
    } as unknown as ArgumentsHost;

    new GlobalExceptionFilter().catch(
      new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Invalid input',
        details: ['field is required'],
        secret: 'must not leave the server',
      }),
      host,
    );

    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid input',
        details: ['field is required'],
      },
    });
  });
});
