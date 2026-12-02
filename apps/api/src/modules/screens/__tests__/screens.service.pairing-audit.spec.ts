import 'reflect-metadata';
import { HttpException, HttpStatus } from '@nestjs/common';
import { AuditAction, ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * Targeted unit tests for the pairing-redesign P2.2 audit + burst-alert seam on
 * the device-bind / confirm / release paths.
 *
 * Contract under test:
 *  - A successful immediate bind writes a SCREEN_DEVICE_BOUND audit row with the
 *    confirmer as actor; a confirmed bind writes SCREEN_BINDING_CONFIRMED; a
 *    release writes SCREEN_RELEASED.
 *  - Audit writes are FIRE-AND-FORGET: an audit service that THROWS does NOT
 *    break the bind (the token is still minted + stashed, the call still
 *    succeeds).
 *  - The per-code attempt-budget trip writes SCREEN_BINDING_REJECTED and fires
 *    the burst alert EXACTLY ONCE (only on the trip, not per attempt).
 *
 * Everything is driven through stubbed deps so the suite stays in the unit pool
 * (the full api jest suite OOMs).
 */
describe('ScreensService — P2.2 pairing audit + burst alert', () => {
  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = overrides.id ?? '44444444-4444-4444-8444-444444444444';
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
    s.createdByUserId = overrides.createdByUserId ?? null;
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

  function makeConfig(requireConfirmation: boolean): { get: jest.Mock } {
    return {
      get: jest.fn((key: string): unknown => {
        if (key === 'PAIRING_REQUIRE_CONFIRMATION') return requireConfirmation;
        throw new Error('unexpected config key ' + key);
      }),
    };
  }

  function makeService(
    screen: Screen,
    opts: {
      requireConfirmation?: boolean;
      pairing: Record<string, jest.Mock>;
      auditLog: Record<string, jest.Mock>;
      gateway?: Record<string, jest.Mock>;
      burstAlert?: Record<string, jest.Mock>;
    },
  ): { svc: ScreensService; saveMock: jest.Mock } {
    const saveMock = jest.fn(async (s: Screen) => s);
    const screenRepo = {
      createQueryBuilder: jest.fn(() => buildFindOneQb(screen)),
      save: saveMock,
      // completeBind mints inside screenRepo.manager.transaction(); route the
      // manager-scoped Screen repo's save() back to the same spy.
      manager: {
        transaction: jest.fn(
          async (cb: (m: unknown) => Promise<unknown>) =>
            cb({ queryRunner: { isTransactionActive: true }, getRepository: () => screenRepo }),
        ),
      },
    } as unknown as Repository<Screen>;

    const organizations = {
      findById: jest.fn(async () => ({ id: 'org-1', name: 'Acme' })),
    };
    const playerConfigBuilder = {
      buildFromResolved: jest.fn(async () => ({})),
      toScreenResponse: jest.fn(() => ({ id: screen.id })),
    };
    const gateway = opts.gateway ?? {
      resolveActorName: jest.fn(async (userId: string) => ({
        userId,
        name: 'Test User',
      })),
      kickPlayerSocket: jest.fn(() => undefined),
    };

    const svc = new ScreensService(
      screenRepo,
      {} as never, // videoWallRepo
      organizations as unknown as never, // organizations
      {} as never, // sites
      opts.pairing as unknown as never, // pairing
      gateway as unknown as never, // gateway
      {} as never, // playlistsLookup
      {} as never, // schedulesLookup
      {} as never, // scheduleResolver
      {} as never, // scheduleTicker
      opts.auditLog as unknown as never, // auditLog
      playerConfigBuilder as unknown as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      makeConfig(opts.requireConfirmation ?? false) as unknown as never, // config
      {} as never, // alertRepo
      opts.burstAlert as unknown as never, // pairingBurstAlert (P2.2, optional)
      {
        assertCanPairWithinQuota: jest.fn(async () => undefined),
        countPairedDisplays: jest.fn(async () => 0),
      } as unknown as never, // screenQuota (@Optional) — under cap
    );
    jest
      .spyOn(svc, 'resolveActiveContentForScreen')
      .mockResolvedValue({} as never);
    return { svc, saveMock };
  }

  const META = { ip: null, userAgent: null };

  it('writes a SCREEN_DEVICE_BOUND audit row with the confirmer as actor on an immediate bind', async () => {
    const unlocked = buildScreen();
    const pairing = {
      consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-A' })),
      stashClaim: jest.fn(async () => undefined),
    };
    const auditLog = { record: jest.fn(async () => true) };
    const { svc, saveMock } = makeService(unlocked, { pairing, auditLog });

    const result = await svc.bindDevice('org-1', 'user-1', unlocked.id, 'ABC234', META);

    expect(result).toEqual({ screenId: unlocked.id, bound: true });
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-1',
        actorUserId: 'user-1',
        actorLabel: 'Test User',
        action: AuditAction.SCREEN_DEVICE_BOUND,
        targetType: 'screen',
        targetId: unlocked.id,
        targetLabel: 'Lobby',
        metadata: { deviceId: 'dev-A' },
      }),
    );
  });

  it('writes SCREEN_BINDING_CONFIRMED on a phase-2 confirm', async () => {
    const unlocked = buildScreen();
    const pairing = {
      consumeVerificationPhrase: jest.fn(async () => true),
      stashClaim: jest.fn(async () => undefined),
    };
    const auditLog = { record: jest.fn(async () => true) };
    const { svc, saveMock } = makeService(unlocked, {
      requireConfirmation: true,
      pairing,
      auditLog,
    });

    const result = await svc.confirmBinding('org-1', 'user-1', unlocked.id, 'dev-C', META);

    expect(result).toEqual({ screenId: unlocked.id, bound: true });
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.SCREEN_BINDING_CONFIRMED,
        actorUserId: 'user-1',
        targetId: unlocked.id,
        metadata: { deviceId: 'dev-C' },
      }),
    );
  });

  it('records the prior claim holder as priorClaimHolderUserId when the confirmer differs (honest trail)', async () => {
    // A re-bind of a screen that was previously claimed by someone else.
    const reclaimed = buildScreen({ createdByUserId: 'issuer-9' });
    const pairing = {
      consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-R' })),
      stashClaim: jest.fn(async () => undefined),
    };
    const auditLog = { record: jest.fn(async () => true) };
    const { svc } = makeService(reclaimed, { pairing, auditLog });

    await svc.bindDevice('org-1', 'confirmer-2', reclaimed.id, 'ABC234', META);

    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.SCREEN_DEVICE_BOUND,
        actorUserId: 'confirmer-2',
        metadata: { deviceId: 'dev-R', priorClaimHolderUserId: 'issuer-9' },
      }),
    );
  });

  it('writes SCREEN_RELEASED on a release', async () => {
    const paired = buildScreen({
      tokenHash: 'sha256-of-token',
      createdByUserId: 'user-1',
      status: ScreenStatus.ONLINE,
    });
    const auditLog = { record: jest.fn(async () => true) };
    const { svc, saveMock } = makeService(paired, { pairing: {}, auditLog });

    await svc.releaseClaim('org-1', paired.id, 'user-1');

    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.SCREEN_RELEASED,
        actorUserId: 'user-1',
        targetId: paired.id,
        // Same actor released their own claim → no separate issuer recorded.
        metadata: {},
      }),
    );
  });

  it('does NOT break the bind when the audit service THROWS (fire-and-forget)', async () => {
    const unlocked = buildScreen();
    const pairing = {
      consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-T' })),
      stashClaim: jest.fn(async () => undefined),
    };
    // A throwing audit stub — simulates a DB/audit outage.
    const auditLog = {
      record: jest.fn(async () => {
        throw new Error('audit DB down');
      }),
    };
    const { svc, saveMock } = makeService(unlocked, { pairing, auditLog });

    // The bind STILL succeeds despite the audit throw.
    const result = await svc.bindDevice('org-1', 'user-1', unlocked.id, 'ABC234', META);

    expect(result).toEqual({ screenId: unlocked.id, bound: true });
    // Token minted + claim stashed regardless of the audit failure.
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(pairing.stashClaim).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledTimes(1);
  });

  it('does NOT break the release when the audit service THROWS', async () => {
    const paired = buildScreen({
      tokenHash: 'sha256-of-token',
      createdByUserId: 'user-1',
      status: ScreenStatus.ONLINE,
    });
    const auditLog = {
      record: jest.fn(async () => {
        throw new Error('audit DB down');
      }),
    };
    const { svc, saveMock } = makeService(paired, { pairing: {}, auditLog });

    const released = await svc.releaseClaim('org-1', paired.id, 'user-1');

    expect(released.createdByUserId).toBeNull();
    expect(released.tokenHash).toBeNull();
    expect(saveMock).toHaveBeenCalledTimes(1);
  });

  it('on a budget trip: writes SCREEN_BINDING_REJECTED, fires the burst alert ONCE, throws 429', async () => {
    const unlocked = buildScreen();
    const pairing = {
      consumeDeviceCode: jest.fn(async () => null), // invalid/expired code
      recordFailedAttempt: jest.fn(async () => ({ attempts: 9, overCap: true })),
      invalidateCode: jest.fn(async () => undefined),
    };
    const auditLog = { record: jest.fn(async () => true) };
    const burstAlert = { notifyBurst: jest.fn(async () => undefined) };
    const { svc, saveMock } = makeService(unlocked, {
      pairing,
      auditLog,
      burstAlert,
    });

    let thrown: unknown;
    try {
      await svc.bindDevice('org-1', 'user-1', unlocked.id, 'BAD234', META);
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(HttpException);
    expect((thrown as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(pairing.invalidateCode).toHaveBeenCalledWith('BAD234');
    // No token minted on the rejection path.
    expect(saveMock).not.toHaveBeenCalled();
    // Audit row for the rejection, with the reason.
    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.SCREEN_BINDING_REJECTED,
        targetId: unlocked.id,
        metadata: { rejectionReason: 'attempt_budget_exceeded' },
      }),
    );
    // Burst alert fires exactly once on the trip.
    expect(burstAlert.notifyBurst).toHaveBeenCalledTimes(1);
    expect(burstAlert.notifyBurst).toHaveBeenCalledWith('org-1', {
      screenId: unlocked.id,
      screenName: 'Lobby',
      attempts: 9,
    });
  });

  it('under the budget: no rejection audit row and no burst alert', async () => {
    const unlocked = buildScreen();
    const pairing = {
      consumeDeviceCode: jest.fn(async () => null),
      recordFailedAttempt: jest.fn(async () => ({ attempts: 1, overCap: false })),
      invalidateCode: jest.fn(async () => undefined),
    };
    const auditLog = { record: jest.fn(async () => true) };
    const burstAlert = { notifyBurst: jest.fn(async () => undefined) };
    const { svc } = makeService(unlocked, { pairing, auditLog, burstAlert });

    await expect(
      svc.bindDevice('org-1', 'user-1', unlocked.id, 'BAD234', META),
    ).rejects.toThrow();

    expect(pairing.invalidateCode).not.toHaveBeenCalled();
    expect(auditLog.record).not.toHaveBeenCalled();
    expect(burstAlert.notifyBurst).not.toHaveBeenCalled();
  });
});
