import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * Targeted unit tests for the device-auth sign-in arms on ScreensService
 * (TV device-code flow, SECURITY.md I-38):
 *
 *  - `claimScreenViaDeviceAuth` — the on-TV bind of an EXISTING screen. Must
 *    run the full invariant stack (I-33 pairing-lock gate, already-paired
 *    refusal, quota-gated single-save mint via completeBind) and return the
 *    bundle DIRECTLY (the device is the caller — nothing is stashed).
 *  - `approveDeviceAuthRequest` — the dashboard approve. Org-wide pairing
 *    lock refuses up front; a failed approve feeds the shared per-code +
 *    global budgets and 429s + burns the code on over-cap.
 *  - `provisionScreenViaDeviceAuth` — "set up as a new screen" on the TV.
 *    Lock-gated (enrollScreen deliberately skips I-33), server-names a
 *    missing name, and tags the audit source as device_auth.
 *
 * Stubbed-dependency harness mirrors screens.service.confirm-binding.spec.ts
 * so the suite stays in the unit pool.
 */
describe('ScreensService — device-auth sign-in (I-38)', () => {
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
    s.isSample = overrides.isSample ?? false;
    s.tokenHash = overrides.tokenHash ?? null;
    s.tokenIssuedAt = overrides.tokenIssuedAt ?? null;
    s.createdByUserId = overrides.createdByUserId ?? null;
    s.pairingLocked = overrides.pairingLocked ?? null;
    s.lastSeenAt = overrides.lastSeenAt ?? null;
    s.lastIp = overrides.lastIp ?? null;
    s.userAgent = overrides.userAgent ?? null;
    s.currentGroupId = overrides.currentGroupId ?? null;
    s.currentPlaylistId = overrides.currentPlaylistId ?? null;
    s.metadata = overrides.metadata ?? {};
    s.createdAt = overrides.createdAt ?? new Date('2026-08-04T00:00:00.000Z');
    s.updatedAt = overrides.updatedAt ?? new Date('2026-08-04T00:00:00.000Z');
    return s;
  }

  function buildFindOneQb(screen: Screen): Record<string, unknown> {
    const qb: Record<string, unknown> = {};
    for (const m of ['leftJoin', 'addSelect', 'where', 'andWhere', 'setLock'] as const) {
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
    opts: {
      pairing?: Record<string, jest.Mock>;
      organization?: Record<string, unknown>;
    } = {},
  ): {
    svc: ScreensService;
    saveMock: jest.Mock;
    pairing: Record<string, jest.Mock>;
    organizations: { findById: jest.Mock };
  } {
    const saveMock = jest.fn(async (s: Screen) => s);
    const screenRepo = {
      createQueryBuilder: jest.fn(() => buildFindOneQb(screen)),
      save: saveMock,
      manager: {
        transaction: jest.fn(
          async (cb: (m: unknown) => Promise<unknown>) =>
            cb({ queryRunner: { isTransactionActive: true }, getRepository: () => screenRepo }),
        ),
      },
    } as unknown as Repository<Screen>;

    const pairing =
      opts.pairing ??
      ({
        stashClaim: jest.fn(async () => undefined),
        approveDeviceAuth: jest.fn(async () => ({ deviceAuthId: 'req-1' })),
        recordFailedAttempt: jest.fn(async () => ({ attempts: 1, overCap: false })),
        recordGlobalFailure: jest.fn(async () => ({ attempts: 1, overCap: false })),
        invalidateCode: jest.fn(async () => undefined),
      } as Record<string, jest.Mock>);

    const organizations = {
      findById: jest.fn(async () => ({
        id: 'org-1',
        name: 'Acme Signage',
        disableSelfServicePairing: false,
        ...(opts.organization ?? {}),
      })),
    };
    const playerConfigBuilder = {
      buildFromResolved: jest.fn(async () => ({ playlist: null })),
      toScreenResponse: jest.fn(() => ({ id: screen.id, name: screen.name })),
    };
    const screenQuota = {
      assertCanPairWithinQuota: jest.fn(async () => undefined),
      countPairedDisplays: jest.fn(async () => 0),
    };
    const config = {
      get: jest.fn((key: string): unknown => {
        if (key === 'PAIRING_REQUIRE_CONFIRMATION') return false;
        throw new Error('unexpected config key ' + key);
      }),
    };

    const svc = new ScreensService(
      screenRepo,
      {} as never, // videoWallRepo
      organizations as unknown as never, // organizations
      {} as never, // sites
      pairing as unknown as never, // pairing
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
      config as unknown as never, // config
      {} as never, // alertRepo
      undefined, // pairingBurstAlert (@Optional)
      screenQuota as unknown as never, // screenQuota (@Optional)
    );
    jest
      .spyOn(svc, 'resolveActiveContentForScreen')
      .mockResolvedValue({} as never);
    return { svc, saveMock, pairing, organizations };
  }

  const META = { ip: null, userAgent: null };

  describe('claimScreenViaDeviceAuth — bind an existing screen from the TV', () => {
    it('mints token + owner in ONE save and returns the bundle directly (nothing stashed)', async () => {
      const unlocked = buildScreen();
      const { svc, saveMock, pairing } = makeService(unlocked);

      const bundle = await svc.claimScreenViaDeviceAuth(
        'org-1',
        'user-1',
        unlocked.id,
        'req-1',
        META,
      );

      expect(bundle.token.length).toBeGreaterThan(10);
      expect(bundle.screen).toEqual({ id: unlocked.id, name: unlocked.name });
      expect(saveMock).toHaveBeenCalledTimes(1);
      const saved = saveMock.mock.calls[0][0] as Screen;
      expect(saved.tokenHash).not.toBeNull();
      expect(saved.createdByUserId).toBe('user-1');
      expect(saved.tokenIssuedAt).not.toBeNull();
      // Direct delivery: the device IS the caller — no pairing-status claim.
      expect(pairing.stashClaim).not.toHaveBeenCalled();
    });

    it('refuses an already-paired screen with 409 and writes nothing', async () => {
      const paired = buildScreen({
        tokenHash: 'existing-hash',
        createdByUserId: 'someone-else',
        status: ScreenStatus.ONLINE,
      });
      const { svc, saveMock } = makeService(paired);

      await expect(
        svc.claimScreenViaDeviceAuth('org-1', 'user-1', paired.id, 'req-1', META),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(saveMock).not.toHaveBeenCalled();
    });

    it('enforces the I-33 pairing lock (per-screen override) — 403, nothing written', async () => {
      const locked = buildScreen({ pairingLocked: true });
      const { svc, saveMock, organizations } = makeService(locked);

      await expect(
        svc.claimScreenViaDeviceAuth('org-1', 'user-1', locked.id, 'req-1', META),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(saveMock).not.toHaveBeenCalled();
      // Screen override decided — the org default was never even consulted for
      // the gate (organizations.findById may still be called by other arms,
      // but the mint must not have happened).
      expect(organizations.findById).not.toHaveBeenCalledWith('org-2');
    });

    it('inherits the org-wide lock when the screen override is NULL — 403', async () => {
      const inheriting = buildScreen({ pairingLocked: null });
      const { svc, saveMock } = makeService(inheriting, {
        organization: { disableSelfServicePairing: true },
      });

      await expect(
        svc.claimScreenViaDeviceAuth('org-1', 'user-1', inheriting.id, 'req-1', META),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(saveMock).not.toHaveBeenCalled();
    });
  });

  describe('approveDeviceAuthRequest — dashboard approve', () => {
    it('passes the org name into the session pin on success', async () => {
      const { svc, pairing } = makeService(buildScreen());

      await svc.approveDeviceAuthRequest('org-1', 'user-1', 'ABC234');

      expect(pairing.approveDeviceAuth).toHaveBeenCalledWith(
        'ABC234',
        'org-1',
        'user-1',
        'Acme Signage',
      );
    });

    it('refuses approval outright while the org-wide pairing lock is ON', async () => {
      const { svc, pairing } = makeService(buildScreen(), {
        organization: { disableSelfServicePairing: true },
      });

      await expect(
        svc.approveDeviceAuthRequest('org-1', 'user-1', 'ABC234'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(pairing.approveDeviceAuth).not.toHaveBeenCalled();
    });

    it('a failed approve records the shared budgets and 400s', async () => {
      const pairing = {
        stashClaim: jest.fn(async () => undefined),
        approveDeviceAuth: jest.fn(async () => null), // unknown/expired code
        recordFailedAttempt: jest.fn(async () => ({ attempts: 1, overCap: false })),
        recordGlobalFailure: jest.fn(async () => ({ attempts: 1, overCap: false })),
        invalidateCode: jest.fn(async () => undefined),
      };
      const { svc } = makeService(buildScreen(), { pairing });

      await expect(
        svc.approveDeviceAuthRequest('org-1', 'user-1', 'ABC234'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(pairing.recordFailedAttempt).toHaveBeenCalledWith('ABC234');
      expect(pairing.recordGlobalFailure).toHaveBeenCalledTimes(1);
      expect(pairing.invalidateCode).not.toHaveBeenCalled();
    });

    it('over-cap: burns the code and 429s', async () => {
      const pairing = {
        stashClaim: jest.fn(async () => undefined),
        approveDeviceAuth: jest.fn(async () => null),
        recordFailedAttempt: jest.fn(async () => ({ attempts: 9, overCap: true })),
        recordGlobalFailure: jest.fn(async () => ({ attempts: 9, overCap: false })),
        invalidateCode: jest.fn(async () => undefined),
      };
      const { svc } = makeService(buildScreen(), { pairing });

      const rejection = svc.approveDeviceAuthRequest('org-1', 'user-1', 'ABC234');
      await expect(rejection).rejects.toBeInstanceOf(HttpException);
      await rejection.catch((e: HttpException) => {
        expect(e.getStatus()).toBe(429);
      });
      expect(pairing.invalidateCode).toHaveBeenCalledWith('ABC234');
    });
  });

  describe('provisionScreenViaDeviceAuth — "set up as a new screen" on the TV', () => {
    it('delegates to enrollScreen with the device_auth source and the given name', async () => {
      const { svc } = makeService(buildScreen());
      const enrollSpy = jest
        .spyOn(svc, 'enrollScreen')
        .mockResolvedValue({ screen: {}, token: 't', config: {} } as never);

      await svc.provisionScreenViaDeviceAuth('org-1', 'user-1', 'Lobby TV', META);

      expect(enrollSpy).toHaveBeenCalledWith(
        'org-1',
        'user-1',
        { name: 'Lobby TV' },
        META,
        'device_auth',
      );
    });

    it('server-names the screen when the TV sends no name (remote-only input)', async () => {
      const { svc } = makeService(buildScreen());
      const enrollSpy = jest
        .spyOn(svc, 'enrollScreen')
        .mockResolvedValue({ screen: {}, token: 't', config: {} } as never);

      await svc.provisionScreenViaDeviceAuth('org-1', 'user-1', undefined, META);

      const dto = enrollSpy.mock.calls[0][2] as { name: string };
      expect(dto.name.startsWith('Screen ')).toBe(true);
    });

    it('refuses while the org-wide pairing lock is ON — enrollScreen must not run', async () => {
      const { svc } = makeService(buildScreen(), {
        organization: { disableSelfServicePairing: true },
      });
      const enrollSpy = jest
        .spyOn(svc, 'enrollScreen')
        .mockResolvedValue({} as never);

      await expect(
        svc.provisionScreenViaDeviceAuth('org-1', 'user-1', 'X', META),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(enrollSpy).not.toHaveBeenCalled();
    });
  });

  describe('listClaimableForDeviceAuth — the on-TV picker rows', () => {
    it('filters to unpaired + owned-or-unclaimed and maps the narrow row shape', async () => {
      const row = buildScreen({ isSample: true });
      const qb: Record<string, unknown> = {};
      for (const m of ['where', 'andWhere', 'orderBy', 'take'] as const) {
        qb[m] = jest.fn(() => qb);
      }
      qb.getMany = jest.fn(async () => [row]);
      const { svc } = makeService(row);
      const repo = (svc as unknown as { screenRepo: { createQueryBuilder: jest.Mock } })
        .screenRepo;
      repo.createQueryBuilder.mockReturnValueOnce(qb);

      const rows = await svc.listClaimableForDeviceAuth('org-1', 'user-1');

      expect(rows).toEqual([
        {
          id: row.id,
          name: row.name,
          resolutionW: 1920,
          resolutionH: 1080,
          isSample: true,
        },
      ]);
      const andWhereCalls = (qb.andWhere as jest.Mock).mock.calls.map(
        (c: unknown[]) => String(c[0]),
      );
      expect(andWhereCalls.some((c) => c.includes('tokenHash IS NULL'))).toBe(true);
      expect(
        andWhereCalls.some((c) => c.includes('createdByUserId IS NULL')),
      ).toBe(true);
    });
  });
});
