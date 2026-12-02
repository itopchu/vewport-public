import { ConflictException, type ExecutionContext, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AGENT_OPERATION_REQUIRED, AGENT_PUBLICATION_REVIEW_REQUIRED, ScreenBulkAction } from '@vewport/shared-types';
import { RequirePublicationReview, type PublicationReviewPolicy } from '../../decorators/require-publication-review.decorator';
import { PublicationReviewGuard } from '../publication-review.guard';

function context(body: unknown, policy?: PublicationReviewPolicy, key = true): ExecutionContext {
  class Fixture {}
  if (policy) RequirePublicationReview(policy)(Fixture);
  return {
    getClass: () => Fixture,
    getHandler: () => () => undefined,
    switchToHttp: () => ({ getRequest: () => ({ body, apiKeyId: key ? 'synthetic-key' : undefined }) }),
  } as unknown as ExecutionContext;
}

describe('PublicationReviewGuard', () => {
  const guard = new PublicationReviewGuard(new Reflector());
  beforeEach(() => { jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { jest.restoreAllMocks(); });

  it('retains native JWT behavior; existing auth/role checks run separately', () => {
    expect(guard.canActivate(context({ enabled: false }, 'always', false))).toBe(true);
  });

  it('denies legacy key writes by default and returns a stable migration code', () => {
    try {
      guard.canActivate(context({}));
      throw new Error('Expected refusal');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: AGENT_PUBLICATION_REVIEW_REQUIRED });
    }
  });

  it('refuses the shared-media import with its immutable-operation migration code', () => {
    try {
      guard.canActivate(context({ url: 'https://example.invalid/poster.png' }, 'immutable-import'));
      throw new Error('Expected refusal');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: AGENT_OPERATION_REQUIRED });
    }
  });

  it.each([{ name: 'Lobby' }, { slug: 'lobby' }, { pairingLocked: true }, { disconnectPin: null }])(
    'permits only identified device/metadata fields before DTO and owner-field checks: %j', body => {
      expect(guard.canActivate(context(body, 'screen-patch'))).toBe(true);
    },
  );

  it.each([
    { enabled: false }, { orientation: 'portrait' }, { resolutionW: 1920 },
    { resolutionH: 1080 }, { forceFullscreen: true }, { currentGroupId: null },
    { siteId: null }, { deviceKind: 'display' }, { capabilities: {} },
    { metadata: { nowPlaying: {} } }, { futureContentField: 'unknown' },
    { name: 'Lobby', enabled: false }, null, [], 'invalid',
  ])('fails closed for display/config/opaque/new PATCH fields and malformed bodies: %j', body => {
    expect(() => guard.canActivate(context(body, 'screen-patch'))).toThrow(ConflictException);
  });

  it('allows force-refresh without granting content assignment authority', () => {
    expect(guard.canActivate(context({ action: ScreenBulkAction.FORCE_REFRESH }, 'screen-bulk'))).toBe(true);
  });

  it.each([ScreenBulkAction.ASSIGN_PLAYLIST, ScreenBulkAction.ENABLE, ScreenBulkAction.DISABLE, undefined])(
    'rejects other bulk actions before any per-screen mutation: %s', action => {
      expect(() => guard.canActivate(context({ action }, 'screen-bulk'))).toThrow(ConflictException);
    },
  );
});
