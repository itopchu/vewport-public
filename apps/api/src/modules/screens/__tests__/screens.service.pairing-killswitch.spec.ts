import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import {
  ScreensService,
  type ScreenOwnershipScope,
} from '../screens.service';

/**
 * Targeted unit tests for the pairing lock gate (`assertPairingAllowed`):
 * the P2.3 org-wide "disable self-service pairing" default PLUS the ADR 175
 * per-screen tri-state override, with the former "restrict pairing to owners"
 * arm REMOVED.
 *
 * Contract under test (gate applied at regeneratePairingCode + bindDevice +
 * confirmBinding, AFTER the tenant-/claim-scoped findOne but BEFORE any side
 * effect — no save, no pairing.issue, no consumeDeviceCode):
 *
 *  - Effective lock = `screen.pairingLocked ?? org.disableSelfServicePairing`.
 *    The override is a TRI-STATE: `true` locks this screen even when the org
 *    default is open; `false` EXPLICITLY OPENS it even when the org-wide
 *    switch is ON; NULL (every pre-existing row) inherits the org default.
 *  - Lock ON ⇒ EVERY dashboard role is refused with 403 — including OWNER
 *    (ADR 175 removed the owner bypass; the OWNER lifts the lock instead).
 *  - SUPER_ADMIN always bypasses (no org read needed).
 *  - When the screen override decides (true OR false), the org is NOT read.
 *  - Lock OFF (org default, screen NULL) ⇒ byte-for-byte unchanged.
 *
 * Everything is driven through stubbed deps so the suite stays in the unit pool
 * (the full api jest suite OOMs).
 */
describe('ScreensService — pairing lock gate (P2.3 + ADR 175 per-screen override)', () => {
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
    s.pairingLocked = overrides.pairingLocked ?? null;
    s.disconnectPinHash = overrides.disconnectPinHash ?? null;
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
      disableSelfServicePairing: boolean;
      pairing: Record<string, jest.Mock>;
    },
  ): {
    svc: ScreensService;
    saveMock: jest.Mock;
    findByIdMock: jest.Mock;
  } {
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

    const findByIdMock = jest.fn(async () => ({
      id: 'org-1',
      name: 'Acme',
      disableSelfServicePairing: opts.disableSelfServicePairing,
    }));
    const organizations = { findById: findByIdMock };
    const playerConfigBuilder = {
      buildFromResolved: jest.fn(async () => ({})),
      toScreenResponse: jest.fn(() => ({ id: screen.id })),
    };

    const svc = new ScreensService(
      screenRepo,
      {} as never, // videoWallRepo
      organizations as unknown as never, // organizations
      {} as never, // sites
      opts.pairing as unknown as never, // pairing
      {} as never, // gateway
      {} as never, // playlistsLookup
      {} as never, // schedulesLookup
      {} as never, // scheduleResolver
      {} as never, // scheduleTicker
      {} as never, // auditLog
      playerConfigBuilder as unknown as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      makeConfig(false) as unknown as never, // config (flag OFF — immediate bind)
      {} as never, // alertRepo
      undefined, // pairingBurstAlert (@Optional)
      {
        assertCanPairWithinQuota: jest.fn(async () => undefined),
        countPairedDisplays: jest.fn(async () => 0),
      } as unknown as never, // screenQuota (@Optional) — under cap
    );
    // completeBind() resolves active content for the config payload — stub it so
    // the full resolver graph is unnecessary.
    jest
      .spyOn(svc, 'resolveActiveContentForScreen')
      .mockResolvedValue({} as never);
    return { svc, saveMock, findByIdMock };
  }

  const META = { ip: null, userAgent: null };

  function ownership(
    userId: string,
    isSuperAdmin = false,
  ): ScreenOwnershipScope {
    return { userId, isSuperAdmin };
  }

  const ISSUE_OK = (): jest.Mock =>
    jest.fn(async () => ({
      code: 'OKC234',
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    }));

  describe('org lock ON, screen NULL (inherit) — every dashboard role refused', () => {
    it.each(['editor-1', 'admin-1', 'owner-1'])(
      'regeneratePairingCode: %s is refused with 403 before any side effect (OWNER included — ADR 175)',
      async (userId) => {
        const unlocked = buildScreen({ pairingLocked: null });
        const pairing = { issue: jest.fn() };
        const { svc, saveMock } = makeService(unlocked, {
          disableSelfServicePairing: true,
          pairing,
        });

        await expect(
          svc.regeneratePairingCode('org-1', unlocked.id, userId, ownership(userId)),
        ).rejects.toBeInstanceOf(ForbiddenException);

        // The gate runs BEFORE any side effect — no pairing code minted.
        expect(saveMock).not.toHaveBeenCalled();
        expect(pairing.issue).not.toHaveBeenCalled();
      },
    );

    it('regeneratePairingCode: SUPER_ADMIN bypasses without reading the org', async () => {
      const unlocked = buildScreen({ pairingLocked: null });
      const pairing = { issue: ISSUE_OK() };
      const { svc, findByIdMock, saveMock } = makeService(unlocked, {
        disableSelfServicePairing: true,
        pairing,
      });

      const challenge = await svc.regeneratePairingCode(
        'org-1',
        unlocked.id,
        'super-1',
        ownership('super-1', true),
      );

      expect(challenge.code).toBe('OKC234');
      expect(saveMock).toHaveBeenCalledTimes(1);
      // The org read is short-circuited for a SUPER_ADMIN.
      expect(findByIdMock).not.toHaveBeenCalled();
    });

    it('bindDevice: OWNER is refused with 403 before consuming the code (ADR 175 — no owner bypass)', async () => {
      const unlocked = buildScreen({ pairingLocked: null });
      const pairing = {
        consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-1' })),
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(unlocked, {
        disableSelfServicePairing: true,
        pairing,
      });

      await expect(
        svc.bindDevice(
          'org-1',
          'owner-1',
          unlocked.id,
          'ABC234',
          META,
          ownership('owner-1'),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // The gate runs BEFORE the code is consumed.
      expect(pairing.consumeDeviceCode).not.toHaveBeenCalled();
      expect(saveMock).not.toHaveBeenCalled();
    });
  });

  describe('per-screen override wins over the org default (ADR 175 tri-state)', () => {
    it('screen pairingLocked=false EXPLICITLY OPENS pairing despite org lock ON — and skips the org read', async () => {
      const explicitlyOpen = buildScreen({ pairingLocked: false });
      const pairing = { issue: ISSUE_OK() };
      const { svc, saveMock, findByIdMock } = makeService(explicitlyOpen, {
        disableSelfServicePairing: true,
        pairing,
      });

      const challenge = await svc.regeneratePairingCode(
        'org-1',
        explicitlyOpen.id,
        'editor-1',
        ownership('editor-1'),
      );

      expect(challenge.code).toBe('OKC234');
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(pairing.issue).toHaveBeenCalledTimes(1);
      // The screen override decided — the org default was never consulted.
      expect(findByIdMock).not.toHaveBeenCalled();
    });

    it('screen pairingLocked=true LOCKS pairing despite org lock OFF — and skips the org read', async () => {
      const locked = buildScreen({ pairingLocked: true });
      const pairing = { issue: jest.fn() };
      const { svc, saveMock, findByIdMock } = makeService(locked, {
        disableSelfServicePairing: false,
        pairing,
      });

      await expect(
        svc.regeneratePairingCode(
          'org-1',
          locked.id,
          'owner-1',
          ownership('owner-1'),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(saveMock).not.toHaveBeenCalled();
      expect(pairing.issue).not.toHaveBeenCalled();
      expect(findByIdMock).not.toHaveBeenCalled();
    });

    it('bindDevice: screen pairingLocked=true refuses before consuming the code, org lock OFF', async () => {
      const locked = buildScreen({ pairingLocked: true });
      const pairing = {
        consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-1' })),
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(locked, {
        disableSelfServicePairing: false,
        pairing,
      });

      await expect(
        svc.bindDevice(
          'org-1',
          'editor-1',
          locked.id,
          'ABC234',
          META,
          ownership('editor-1'),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(pairing.consumeDeviceCode).not.toHaveBeenCalled();
      expect(saveMock).not.toHaveBeenCalled();
    });

    it('bindDevice: screen pairingLocked=false binds despite org lock ON (bound:true)', async () => {
      const explicitlyOpen = buildScreen({ pairingLocked: false });
      const pairing = {
        consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-open' })),
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(explicitlyOpen, {
        disableSelfServicePairing: true,
        pairing,
      });

      const result = await svc.bindDevice(
        'org-1',
        'editor-1',
        explicitlyOpen.id,
        'ABC234',
        META,
        ownership('editor-1'),
      );

      expect(result).toEqual({ screenId: explicitlyOpen.id, bound: true });
      expect(pairing.consumeDeviceCode).toHaveBeenCalledTimes(1);
      expect(saveMock).toHaveBeenCalledTimes(1);
      // (No org-read assertion here: the GATE skipped its read, but
      // completeBind legitimately loads the org to build the pair bundle.)
    });

    it('SUPER_ADMIN bypasses even a screen-level lock', async () => {
      const locked = buildScreen({ pairingLocked: true });
      const pairing = { issue: ISSUE_OK() };
      const { svc, saveMock, findByIdMock } = makeService(locked, {
        disableSelfServicePairing: false,
        pairing,
      });

      const challenge = await svc.regeneratePairingCode(
        'org-1',
        locked.id,
        'super-1',
        ownership('super-1', true),
      );

      expect(challenge.code).toBe('OKC234');
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(findByIdMock).not.toHaveBeenCalled();
    });
  });

  describe('org lock OFF, screen NULL (default) — unchanged for every caller', () => {
    it('regeneratePairingCode: an ordinary member still mints a code', async () => {
      const unlocked = buildScreen({ pairingLocked: null });
      const pairing = { issue: ISSUE_OK() };
      const { svc, saveMock } = makeService(unlocked, {
        disableSelfServicePairing: false,
        pairing,
      });

      const challenge = await svc.regeneratePairingCode(
        'org-1',
        unlocked.id,
        'editor-1',
        ownership('editor-1'),
      );

      expect(challenge.code).toBe('OKC234');
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(pairing.issue).toHaveBeenCalledTimes(1);
    });

    it('bindDevice: an ordinary member still binds (bound:true)', async () => {
      const unlocked = buildScreen({ pairingLocked: null });
      const pairing = {
        consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-edt' })),
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(unlocked, {
        disableSelfServicePairing: false,
        pairing,
      });

      const result = await svc.bindDevice(
        'org-1',
        'editor-1',
        unlocked.id,
        'ABC234',
        META,
        ownership('editor-1'),
      );

      expect(result).toEqual({ screenId: unlocked.id, bound: true });
      expect(saveMock).toHaveBeenCalledTimes(1);
    });
  });
});
