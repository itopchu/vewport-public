import 'reflect-metadata';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { EntityManager, Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * Unit tests for the screen-lock split — see screen-pairing feature work
 * Session 2026-05-26 ("screen lock doesn't work"). Once a screen is bound
 * to a device (tokenHash != null) the operator must explicitly unlock it
 * before a new pairing code can be issued, and the existing player
 * socket must be kicked at unlock time so the displaced device returns
 * to its pairing screen within milliseconds rather than its next 401.
 *
 * The cases below stub only the screen repository, the pairing service,
 * and the gateway. Other ScreensService deps are cast to `never` because
 * the lock paths never reach them.
 */
describe('ScreensService — lock guard, unlockScreen, and proactive kick', () => {
  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = overrides.id ?? '11111111-1111-4111-8111-111111111111';
    s.organizationId = overrides.organizationId ?? 'org-1';
    s.name = overrides.name ?? 'Lobby';
    s.slug = overrides.slug ?? 'lobby';
    s.orientation = overrides.orientation ?? ScreenOrientation.LANDSCAPE;
    s.resolutionW = overrides.resolutionW ?? 1920;
    s.resolutionH = overrides.resolutionH ?? 1080;
    s.status = overrides.status ?? ScreenStatus.PAIRING;
    s.enabled = overrides.enabled ?? true;
    s.tokenHash = overrides.tokenHash ?? null;
    s.tokenIssuedAt = overrides.tokenIssuedAt ?? null;
    s.lastSeenAt = overrides.lastSeenAt ?? null;
    s.lastIp = overrides.lastIp ?? null;
    s.userAgent = overrides.userAgent ?? null;
    s.currentGroupId = overrides.currentGroupId ?? null;
    s.currentPlaylistId = overrides.currentPlaylistId ?? null;
    s.metadata = overrides.metadata ?? {};
    s.createdAt = overrides.createdAt ?? new Date('2026-04-25T00:00:00.000Z');
    s.updatedAt = overrides.updatedAt ?? new Date('2026-04-25T00:00:00.000Z');
    return s;
  }

  /**
   * `ScreensService.findOne` runs a hand-written QueryBuilder with a
   * LEFT JOIN to playlists, so the lock/unlock/rotate paths can only be
   * driven by stubbing the full QB chain — `repo.findOne` is never
   * called. Build a fluent stub that resolves to the supplied entity
   * for the lock test fixtures.
   */
  function buildFindOneQb(screen: Screen): Record<string, unknown> {
    const qb: Record<string, unknown> = {};
    const chain = ['leftJoin', 'addSelect', 'where', 'andWhere', 'setLock'] as const;
    for (const m of chain) {
      qb[m] = jest.fn(() => qb);
    }
    qb.getRawAndEntities = jest.fn(async () => ({
      entities: [screen],
      raw: [{ s_currentPlaylistName: null }],
    }));
    return qb;
  }

  function makeService(
    screen: Screen,
    // Paired-display quota gate; defaults to always-pass. rotateToken only calls
    // assertCanPairWithinQuota when the row had NO token (a released screen
    // re-pairing acquires a NEW slot); a live-token rotation re-acquires the same
    // slot and must NOT be gated.
    screenQuota?: Record<string, jest.Mock>,
  ): {
    svc: ScreensService;
    saveMock: jest.Mock;
    issueMock: jest.Mock;
    kickMock: jest.Mock;
    screenQuota: Record<string, jest.Mock>;
  } {
    const saveMock = jest.fn(async (s: Screen) => s);
    const screenRepo = {
      createQueryBuilder: jest.fn(() => buildFindOneQb(screen)),
      save: saveMock,
    } as unknown as Repository<Screen>;

    // Focused transaction adapter; remaining-mutations.spec covers rollback/interleaving.
    const manager = Object.assign({}, Reflect.get(screenRepo, 'manager'), {
      query: jest.fn(async () => []), queryRunner: { isTransactionActive: true }, getRepository: () => screenRepo,
    });
    Object.assign(manager, { transaction: async <T>(work: (value: EntityManager) => Promise<T>) => work(manager as unknown as EntityManager) });
    Object.assign(screenRepo, { manager });

    const issueMock = jest.fn(async () => ({
      code: 'TEST-CODE',
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    }));
    const pairing = { issue: issueMock } as unknown as never;

    const kickMock = jest.fn(() => true);
    const gateway = { kickPlayerSocket: kickMock } as unknown as never;

    const quota =
      screenQuota ??
      ({
        assertCanPairWithinQuota: jest.fn(async () => undefined),
        countPairedDisplays: jest.fn(async () => 0),
      } as Record<string, jest.Mock>);

    const svc = new ScreensService(
      screenRepo,
      {} as never, // layoutRepo
      {} as never, // organizations
      {} as never, // sites
      pairing,
      gateway,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      {} as never, // config
      {} as never, // alertRepo (P2)
      undefined, // pairingBurstAlert (@Optional)
      quota as unknown as never, // screenQuota (@Optional)
    );
    return { svc, saveMock, issueMock, kickMock, screenQuota: quota };
  }

  describe('regeneratePairingCode', () => {
    it('refuses to mint a fresh code while the screen is locked', async () => {
      const locked = buildScreen({
        tokenHash: 'sha256-of-bound-device-token',
        status: ScreenStatus.ONLINE,
      });
      const { svc, saveMock, issueMock } = makeService(locked);

      // Phase 4b: regeneratePairingCode now takes the issuing user
      // id as a 3rd arg (stamped into the Redis payload so pair()
      // can claim the screen for that user).
      await expect(
        svc.regeneratePairingCode('org-1', locked.id, 'actor-user'),
      ).rejects.toBeInstanceOf(ConflictException);
      // Neither persistence nor the Redis pairing-issue side effect ran.
      expect(saveMock).not.toHaveBeenCalled();
      expect(issueMock).not.toHaveBeenCalled();
    });

    it('issues a new code when the screen is already unlocked', async () => {
      const unlocked = buildScreen({
        tokenHash: null,
        status: ScreenStatus.PAIRING,
      });
      const { svc, saveMock, issueMock } = makeService(unlocked);

      const challenge = await svc.regeneratePairingCode(
        'org-1',
        unlocked.id,
        'actor-user',
      );

      expect(challenge.code).toBe('TEST-CODE');
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(issueMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('unlockScreen', () => {
    it('clears tokenHash + tokenIssuedAt, flips status to pairing, and kicks the live socket', async () => {
      const locked = buildScreen({
        tokenHash: 'sha256-of-bound-device-token',
        tokenIssuedAt: new Date('2026-05-01T00:00:00.000Z'),
        status: ScreenStatus.ONLINE,
      });
      const { svc, saveMock, kickMock } = makeService(locked);

      const result = await svc.unlockScreen('org-1', locked.id, 'admin-user-1');

      expect(result.tokenHash).toBeNull();
      expect(result.tokenIssuedAt).toBeNull();
      expect(result.status).toBe(ScreenStatus.PAIRING);
      expect(saveMock).toHaveBeenCalledTimes(1);
      // Proactive kick fires after the DB save so the player can't reconnect
      // and miss the revoke.
      expect(kickMock).toHaveBeenCalledTimes(1);
      expect(kickMock).toHaveBeenCalledWith(locked.id, 'unlocked');
    });

    it('is idempotent and skips the kick when the screen is already unlocked', async () => {
      const alreadyUnlocked = buildScreen({
        tokenHash: null,
        status: ScreenStatus.PAIRING,
      });
      const { svc, saveMock, kickMock } = makeService(alreadyUnlocked);

      const result = await svc.unlockScreen('org-1', alreadyUnlocked.id, 'admin-user-1');

      expect(result.tokenHash).toBeNull();
      // No write, no kick — early-return because there's nothing to revoke.
      expect(saveMock).not.toHaveBeenCalled();
      expect(kickMock).not.toHaveBeenCalled();
    });

    it('still resolves successfully when the gateway kick throws', async () => {
      const locked = buildScreen({
        tokenHash: 'sha256-of-bound-device-token',
        tokenIssuedAt: new Date('2026-05-01T00:00:00.000Z'),
        status: ScreenStatus.ONLINE,
      });
      const { svc, kickMock } = makeService(locked);
      kickMock.mockImplementation(() => {
        throw new Error('socket layer broken');
      });

      // The lock must still be released in the DB even if the kick layer
      // is unreachable — otherwise a flaky WS service could leave a screen
      // permanently locked.
      await expect(
        svc.unlockScreen('org-1', locked.id, 'admin-user-1'),
      ).resolves.toMatchObject({
        tokenHash: null,
        status: ScreenStatus.PAIRING,
      });
    });
  });

  describe('rotateToken', () => {
    it('kicks the live socket on rotation when a token existed', async () => {
      const locked = buildScreen({
        tokenHash: 'sha256-of-bound-device-token',
        tokenIssuedAt: new Date('2026-05-01T00:00:00.000Z'),
        status: ScreenStatus.ONLINE,
      });
      const { svc, kickMock, issueMock } = makeService(locked);

      const challenge = await svc.rotateToken('org-1', locked.id, 'admin-user-1');

      expect(challenge.code).toBe('TEST-CODE');
      expect(issueMock).toHaveBeenCalledTimes(1);
      expect(kickMock).toHaveBeenCalledWith(locked.id, 'rotated');
    });

    it('does NOT kick when the screen had no token to revoke', async () => {
      const unlocked = buildScreen({
        tokenHash: null,
        status: ScreenStatus.PAIRING,
      });
      const { svc, kickMock } = makeService(unlocked);

      await svc.rotateToken('org-1', unlocked.id, 'admin-user-1');

      // Nothing to disconnect — skip the kick entirely so we don't emit a
      // bogus `pairing:revoked` to a phantom socket.
      expect(kickMock).not.toHaveBeenCalled();
    });

    it('no double-count: rotating a LIVE token does NOT re-assert the cap (slot is re-acquired, not new)', async () => {
      // A paired screen at the EXACT cap must still be rotatable — the slot it
      // already holds carries over, so the quota gate must be SKIPPED.
      const locked = buildScreen({
        tokenHash: 'sha256-of-bound-device-token',
        tokenIssuedAt: new Date('2026-05-01T00:00:00.000Z'),
        status: ScreenStatus.ONLINE,
      });
      const screenQuota = {
        // Would throw if ever called — proving rotate did NOT gate.
        assertCanPairWithinQuota: jest.fn(async () => {
          throw new ForbiddenException('should not be called for a live rotate');
        }),
        countPairedDisplays: jest.fn(async () => 1),
      };
      const { svc, issueMock } = makeService(locked, screenQuota);

      const challenge = await svc.rotateToken('org-1', locked.id, 'admin-user-1');

      expect(challenge.code).toBe('TEST-CODE');
      expect(issueMock).toHaveBeenCalledTimes(1);
      // hadToken === true → the cap is NOT re-checked.
      expect(screenQuota.assertCanPairWithinQuota).not.toHaveBeenCalled();
    });

    it('released screen re-pairing at the cap IS blocked (rotate of a token-less row asserts the cap)', async () => {
      // A released screen (no token) being rotated will acquire a NEW slot, so
      // the cap is asserted — and at the cap it must be refused.
      const released = buildScreen({ tokenHash: null, status: ScreenStatus.PAIRING });
      const screenQuota = {
        assertCanPairWithinQuota: jest.fn(async () => {
          throw new ForbiddenException({
            code: 'PLAN_LIMIT_EXCEEDED',
            limit: 1,
            current: 1,
            plan: 'free',
            kind: 'screens',
            upgradePath: '/billing?suggested=starter',
          });
        }),
        countPairedDisplays: jest.fn(async () => 1),
      };
      const { svc, saveMock, issueMock } = makeService(released, screenQuota);

      await expect(
        svc.rotateToken('org-1', released.id, 'admin-user-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // hadToken === false → the cap IS checked, and it blocked before any write.
      expect(screenQuota.assertCanPairWithinQuota).toHaveBeenCalledTimes(1);
      expect(saveMock).not.toHaveBeenCalled();
      expect(issueMock).not.toHaveBeenCalled();
    });
  });
});
