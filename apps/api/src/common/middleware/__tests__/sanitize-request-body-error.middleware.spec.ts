import { HttpException, Logger } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { GlobalExceptionFilter } from '../../filters/global-exception.filter';
import { captureException } from '../../../config/sentry';
import { sanitizeRequestBodyError } from '../sanitize-request-body-error.middleware';

jest.mock('../../../config/sentry', () => ({ captureException: jest.fn(async () => undefined) }));

function normalize(error: unknown): unknown {
  let result: unknown;
  const next: NextFunction = (value?: unknown) => { result = value; };
  sanitizeRequestBodyError(error, {} as Request, {} as Response, next);
  return result;
}

describe('parser error normalization before Nest routing', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [400, { type: 'entity.parse.failed' }],
    [400, { code: 'Z_DATA_ERROR' }],
    [400, { code: 'Z_BUF_ERROR' }],
    [400, { code: 'Z_NEED_DICT' }],
    [413, { type: 'entity.too.large' }],
    [413, { type: 'parameters.too.many' }],
    [415, { type: 'charset.unsupported' }],
    [415, { type: 'encoding.unsupported' }],
  ] as const)('normalizes known parser status %s without retaining private material', (status, fields) => {
    const marker = 'synthetic_private_body_and_native_detail';
    const original = Object.assign(new Error(marker), {
      status, statusCode: status, expose: true, ...fields,
      body: marker, headers: { authorization: marker }, cause: new Error(marker),
    });
    const error = normalize(original);
    expect(error).toBeInstanceOf(HttpException);
    expect(error).not.toBe(original);
    const normalized = error as HttpException;
    expect(normalized.getStatus()).toBe(status);
    expect(JSON.stringify(normalized.getResponse())).not.toContain(marker);
    expect(normalized.stack).not.toContain(marker);
    expect(normalized).not.toHaveProperty('cause');
    expect(normalized).not.toHaveProperty('body');
    expect(normalized).not.toHaveProperty('headers');
    expect(original.message).toBe(marker);
    expect(original.body).toBe(marker);
  });

  it.each([
    Object.assign(new Error('private'), { status: 400, statusCode: 400, expose: true }),
    Object.assign(new Error('private'), { status: 400, statusCode: 413, expose: true, type: 'entity.parse.failed' }),
    Object.assign(new Error('private'), { status: 400, statusCode: 400, expose: false, type: 'entity.parse.failed' }),
    Object.assign(new Error('private'), { status: 400, statusCode: 400, expose: true, type: 'entity.too.large' }),
    Object.assign(new Error('private'), { status: 500, statusCode: 500, expose: true, type: 'stream.not.readable' }),
    Object.assign(new Error('private'), { status: 500, statusCode: 500, expose: true, type: 'stream.encoding.set' }),
    Object.assign(new Error('private'), { status: 403, statusCode: 403, expose: true, type: 'entity.verify.failed' }),
    { status: 400, statusCode: 400, expose: true, type: 'entity.parse.failed' },
  ])('preserves unknown, inconsistent and independently owned errors', error => {
    expect(normalize(error)).toBe(error);
  });

  it('returns generic parser errors through the real global filter without content logs or reporting', () => {
    const marker = 'synthetic_request_body_secret';
    const parser = Object.assign(new SyntaxError(marker), {
      status: 400, statusCode: 400, expose: true, type: 'entity.parse.failed', body: marker,
    });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const host = { switchToHttp: () => ({
      getResponse: () => ({ status }), getRequest: () => ({ method: 'POST', url: '/' + marker }),
    }) } as unknown as ArgumentsHost;
    const reports = jest.mocked(captureException).mock.calls.length;
    new GlobalExceptionFilter().catch(normalize(parser), host);
    expect(status).toHaveBeenCalledWith(400);
    expect(JSON.stringify(json.mock.calls)).not.toContain(marker);
    expect(warn).toHaveBeenCalledWith('POST [unmatched] -> 400 BAD_REQUEST');
    expect(JSON.stringify(warn.mock.calls)).not.toContain(marker);
    expect(error).not.toHaveBeenCalled();
    expect(jest.mocked(captureException).mock.calls).toHaveLength(reports);
  });
});
