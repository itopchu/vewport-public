import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { ApiKeyScope } from '@vewport/shared-types';
import { ScopesGuard } from '../../../common/guards/scopes.guard';
import { REQUIRE_SCOPES_KEY } from '../../../common/decorators/require-scopes.decorator';
import { ScreensController } from '../screens.controller';

/**
 * FIX 1 regression — ScopesGuard on the /screens write surface.
 *
 * Before: `@Controller('screens')` had NO ScopesGuard and no write handler
 * carried `@RequireScopes`, so an X-API-Key with zero/read scopes reached the
 * FULL screens write surface. After: every mutating handler declares a scope
 * (`screens:write`, or `screens:publish` on PUT :id/playlist) and the class
 * stacks ScopesGuard last, while GET handlers stay unscoped so zero-scope keys
 * keep read access by design.
 */
describe('ScreensController — API-key scope enforcement (FIX 1)', () => {
  const reflector = new Reflector();
  const guard = new ScopesGuard(reflector);

  type Handler = (...args: never[]) => unknown;
  const proto = ScreensController.prototype as unknown as Record<string, Handler>;

  function ctxFor(handler: Handler, req: Partial<Request>): ExecutionContext {
    return {
      switchToHttp: () => ({ getRequest: () => req as Request }),
      getHandler: () => handler,
      getClass: () => ScreensController,
    } as unknown as ExecutionContext;
  }

  // Every mutating handler + the scope it must require.
  const writeScopes: Array<[string, ApiKeyScope]> = [
    ['create', 'screens:write'],
    ['bulk', 'screens:write'],
    ['update', 'screens:write'],
    ['remove', 'screens:write'],
    ['regeneratePairingCode', 'screens:write'],
    ['pairDevice', 'screens:write'],
    ['confirmBinding', 'screens:write'],
    ['confirmBindings', 'screens:write'],
    ['rotateToken', 'screens:write'],
    ['unlock', 'screens:write'],
    ['release', 'screens:write'],
    ['sendCommand', 'screens:write'],
    ['assignGroup', 'screens:write'],
    ['assignKioskApp', 'screens:write'],
    ['setEmergencyOverride', 'screens:write'],
    ['recordScreen', 'screens:write'],
    ['assignPlaylist', 'screens:publish'],
  ];

  const readHandlers = [
    'list',
    'stats',
    'findOne',
    'listSchedulesForScreen',
    'getActiveContent',
    'getNowPlaying',
  ];

  it.each(writeScopes)(
    'write handler %s declares @RequireScopes(%s)',
    (name, scope) => {
      expect(reflector.get(REQUIRE_SCOPES_KEY, proto[name])).toEqual([scope]);
    },
  );

  it.each(readHandlers)('read handler %s declares NO required scope', (name) => {
    expect(reflector.get(REQUIRE_SCOPES_KEY, proto[name])).toBeUndefined();
  });

  it('403s a zero-scope key on a screens write (update)', () => {
    const ctx = ctxFor(proto.update, { apiKeyId: 'k1', apiKeyScopes: [] });
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('403s a read-scope-only key on the publish write (assignPlaylist)', () => {
    const ctx = ctxFor(proto.assignPlaylist, {
      apiKeyId: 'k1',
      apiKeyScopes: ['screens:write'],
    });
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('allows a zero-scope key on a screens read (findOne → 200)', () => {
    const ctx = ctxFor(proto.findOne, { apiKeyId: 'k1', apiKeyScopes: [] });
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('allows a key carrying screens:write on a write', () => {
    const ctx = ctxFor(proto.update, {
      apiKeyId: 'k1',
      apiKeyScopes: ['screens:write'],
    });
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('allows a first-party JWT (no apiKeyId) on a write', () => {
    const ctx = ctxFor(proto.update, { apiKeyScopes: undefined });
    expect(guard.canActivate(ctx)).toBe(true);
  });
});
