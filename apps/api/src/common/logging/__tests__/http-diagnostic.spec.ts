import { Logger } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { lastValueFrom, of, throwError } from 'rxjs';
import { LoggingInterceptor } from '../../interceptors/logging.interceptor';
import { httpDiagnosticLabel } from '../http-diagnostic.util';

describe('HTTP diagnostics', () => {
  const secret = 'synthetic_query_and_path_secret';
  function request(route: unknown = { path: '/media/:token' }): Request {
    return {
      method: 'GET',
      route,
      url: '/' + secret + '?token=' + secret,
      originalUrl: '/' + secret,
    } as Request;
  }
  afterEach(() => jest.restoreAllMocks());

  it('uses the registered route template, excluding actual URL/path/query values', () => {
    expect(httpDiagnosticLabel(request())).toBe('GET /media/:token');
  });

  it.each([
    undefined,
    null,
    { path: /secret/ },
    { path: '/' + secret.repeat(100) },
    { path: '/bad\n' + secret },
  ])('uses a fixed unmatched label for absent or unsafe route metadata', (route) => {
    expect(httpDiagnosticLabel({ ...request(), route } as Request)).toBe('GET [unmatched]');
  });

  it.each([false, true])(
    'access log omits secrets on success/failure (failure=%s)',
    async (fail) => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const context = {
        getType: () => 'http',
        switchToHttp: () => ({
          getRequest: () => request(),
          getResponse: () => ({ statusCode: 200 }),
        }),
      } as unknown as ExecutionContext;
      const stream = new LoggingInterceptor().intercept(context, {
        handle: () => (fail ? throwError(() => new Error(secret)) : of('ok')),
      });
      if (fail) await expect(lastValueFrom(stream)).rejects.toThrow(secret);
      else expect(await lastValueFrom(stream)).toBe('ok');
      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(/^GET \/media\/:token (200|500) \d+(\.\d+)?ms$/),
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
    },
  );
});
