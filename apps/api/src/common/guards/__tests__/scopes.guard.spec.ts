import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { ApiKeyScope } from '@vewport/shared-types';
import { ScopesGuard } from '../scopes.guard';
import { REQUIRE_SCOPES_KEY } from '../../decorators/require-scopes.decorator';

/**
 * P3 — ScopesGuard. Enforces `@RequireScopes(...)` ONLY for X-API-Key requests;
 * first-party JWT/web requests (no apiKeyId) bypass. A key with no scopes stays
 * read-only.
 */
describe('ScopesGuard (P3)', () => {
  function makeCtx(req: Partial<Request>): ExecutionContext {
    return {
      switchToHttp: () => ({ getRequest: () => req as Request }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as unknown as ExecutionContext;
  }

  function guardWith(required: ApiKeyScope[] | undefined): ScopesGuard {
    const reflector = {
      getAllAndOverride: jest.fn(() => required),
    } as unknown as Reflector;
    return new ScopesGuard(reflector);
  }

  it('allows when the handler declares no required scopes', () => {
    const guard = guardWith(undefined);
    expect(guard.canActivate(makeCtx({ apiKeyId: 'k1', apiKeyScopes: [] }))).toBe(true);
  });

  it('bypasses the check for a first-party (JWT) request — no apiKeyId', () => {
    const guard = guardWith(['designs:write']);
    // A JWT request never has apiKeyId, so scopes never apply.
    expect(guard.canActivate(makeCtx({ apiKeyScopes: undefined }))).toBe(true);
  });

  it('allows a key that carries every required scope', () => {
    const guard = guardWith(['designs:write']);
    expect(
      guard.canActivate(makeCtx({ apiKeyId: 'k1', apiKeyScopes: ['designs:write', 'media:write'] })),
    ).toBe(true);
  });

  it('rejects a key missing a required scope (403) and names it', () => {
    const guard = guardWith(['screens:publish']);
    const ctx = makeCtx({ apiKeyId: 'k1', apiKeyScopes: ['media:write'] });
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    try {
      guard.canActivate(ctx);
    } catch (e) {
      expect((e as ForbiddenException).message).toContain('screens:publish');
    }
  });

  it('rejects a legacy key with no scopes on a scoped write', () => {
    const guard = guardWith(['designs:write']);
    expect(() => guard.canActivate(makeCtx({ apiKeyId: 'k1', apiKeyScopes: [] }))).toThrow(
      ForbiddenException,
    );
  });

  it('reads the required scopes from the @RequireScopes metadata key', () => {
    const getAllAndOverride = jest.fn(() => ['media:write'] as ApiKeyScope[]);
    const guard = new ScopesGuard({ getAllAndOverride } as unknown as Reflector);
    guard.canActivate(makeCtx({ apiKeyId: 'k', apiKeyScopes: ['media:write'] }));
    expect(getAllAndOverride).toHaveBeenCalledWith(REQUIRE_SCOPES_KEY, expect.any(Array));
  });
});
