import 'reflect-metadata';
import { UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { DualAuthGuard } from '../dual-auth.guard';
import type { ApiKeyGuard } from '../api-key.guard';
import type { JwtAuthGuard } from '../../../modules/auth/guards/jwt-auth.guard';

interface MutableRequest {
  headers: Record<string, string | string[] | undefined>;
}

function makeContext(req: MutableRequest): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: <T>(): T => req as unknown as T,
      getResponse: <T>(): T => ({}) as unknown as T,
      getNext: <T>(): T => ({}) as unknown as T,
    }),
    getHandler: () => () => undefined,
    getClass: () => class {},
    getArgs: () => [] as unknown[],
    getArgByIndex: () => undefined,
    switchToRpc: () => ({}) as never,
    switchToWs: () => ({}) as never,
    getType: () => 'http',
  } as unknown as ExecutionContext;
}

function build(opts: {
  apiKeyActivate?: jest.Mock;
  jwtActivate?: jest.Mock;
}) {
  const apiKeyGuard = {
    canActivate: opts.apiKeyActivate ?? jest.fn(),
  } as unknown as ApiKeyGuard;
  const jwtAuthGuard = {
    canActivate: opts.jwtActivate ?? jest.fn(),
  } as unknown as JwtAuthGuard;
  return {
    guard: new DualAuthGuard(apiKeyGuard, jwtAuthGuard),
    apiKeyGuard,
    jwtAuthGuard,
  };
}

describe('DualAuthGuard', () => {
  it('1) delegates to ApiKeyGuard when the X-API-Key header is present', async () => {
    const apiKeyActivate = jest.fn(async () => true);
    const jwtActivate = jest.fn(async () => {
      throw new Error('should not be called');
    });
    const { guard, apiKeyGuard } = build({ apiKeyActivate, jwtActivate });
    const ctx = makeContext({ headers: { 'x-api-key': 'sc_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxx' } });

    const result = await guard.canActivate(ctx);
    expect(result).toBe(true);
    expect(apiKeyGuard.canActivate).toHaveBeenCalledWith(ctx);
    expect(jwtActivate).not.toHaveBeenCalled();
  });

  it('2) delegates to JwtAuthGuard when the X-API-Key header is absent', async () => {
    const apiKeyActivate = jest.fn(async () => {
      throw new Error('should not be called');
    });
    const jwtActivate = jest.fn(() => true);
    const { guard, jwtAuthGuard } = build({ apiKeyActivate, jwtActivate });
    const ctx = makeContext({ headers: {} });

    const result = await guard.canActivate(ctx);
    expect(result).toBe(true);
    expect(jwtAuthGuard.canActivate).toHaveBeenCalledWith(ctx);
    expect(apiKeyActivate).not.toHaveBeenCalled();
  });

  it('3) surfaces the original exception when ApiKeyGuard rejects (no swallowing)', async () => {
    const original = new UnauthorizedException({
      code: 'API_KEY_INVALID',
      message: 'boom',
    });
    const apiKeyActivate = jest.fn(async () => {
      throw original;
    });
    const jwtActivate = jest.fn(async () => {
      throw new Error('should not be called');
    });
    const { guard } = build({ apiKeyActivate, jwtActivate });
    const ctx = makeContext({ headers: { 'x-api-key': 'sc_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxx' } });

    await expect(guard.canActivate(ctx)).rejects.toBe(original);
    expect(jwtActivate).not.toHaveBeenCalled();
  });
});
