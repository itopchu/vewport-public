import 'reflect-metadata';
import { ConflictException, ForbiddenException, Logger } from '@nestjs/common';
import {
  BillingPlan,
  ScreenOrientation,
  ScreenStatus,
  type PlanLimitError,
} from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * Targeted unit tests for the pairing-redesign P2.1 mutual-confirmation flow on
 * the device-bind path.
 *
 * The contract under test:
 *  - FLAG OFF (default): `bindDevice` is byte-for-byte the legacy immediate bind
 *    — it consumes the code AND mints the token in one save, returning
 *    { bound:true }. No phrase is ever stashed.
 *  - FLAG ON: `bindDevice` becomes PHASE 1 — it consumes the code, stashes a
 *    verification phrase, and returns { bound:false, verification } WITHOUT
 *    writing tokenHash / createdByUserId (the screen row stays unpaired, so the
 *    DB CHECK CK_screens_no_token_without_owner is never approached). The token
 *    is minted only at `confirmBinding` (PHASE 2), and only when a live phrase
 *    exists — otherwise a 409 with NO token written.
 *
 * Everything is driven through stubbed deps so the suite stays in the unit pool
 * (the full api jest suite OOMs).
 */
describe('ScreensService — P2.1 mutual-confirmation bind', () => {
  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = overrides.id ?? '33333333-3333-4333-8333-333333333333';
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

  function makeConfig(requireConfirmation: boolean): {
    get: jest.Mock;
  } {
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
      requireConfirmation: boolean;
      pairing: Record<string, jest.Mock>;
      // Paired-display quota gate. Defaults to an always-pass stub; a test that
      // exercises the cap passes one whose assertCanPairWithinQuota throws.
      screenQuota?: Record<string, jest.Mock>;
    },
  ): { svc: ScreensService; saveMock: jest.Mock; screenQuota: Record<string, jest.Mock> } {
    const saveMock = jest.fn(async (s: Screen) => s);
    // completeBind now mints inside screenRepo.manager.transaction(); model that
    // by invoking the callback with a manager whose getRepository(Screen) routes
    // save() back to the same spy (so existing assertions on saveMock hold).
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

    const screenQuota =
      opts.screenQuota ??
      ({
        assertCanPairWithinQuota: jest.fn(async () => undefined),
        countPairedDisplays: jest.fn(async () => 0),
      } as Record<string, jest.Mock>);

    const organizations = {
      findById: jest.fn(async () => ({ id: 'org-1', name: 'Acme' })),
    };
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
      makeConfig(opts.requireConfirmation) as unknown as never, // config
      {} as never, // alertRepo
      undefined, // pairingBurstAlert (@Optional)
      screenQuota as unknown as never, // screenQuota (@Optional)
    );
    // completeBind() calls this.resolveActiveContentForScreen — stub it so the
    // config builder never needs the full resolver dependency graph.
    jest
      .spyOn(svc, 'resolveActiveContentForScreen')
      .mockResolvedValue({} as never);
    return { svc, saveMock, screenQuota };
  }

  const META = { ip: null, userAgent: null };

  describe('flag OFF — unchanged immediate bind', () => {
    it('consumes the code and mints the token in one save (bound:true), NO phrase stashed', async () => {
      const unlocked = buildScreen();
      const pairing = {
        consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-OFF' })),
        stashVerificationPhrase: jest.fn(async () => undefined),
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(unlocked, {
        requireConfirmation: false,
        pairing,
      });

      const result = await svc.bindDevice(
        'org-1',
        'user-1',
        unlocked.id,
        'ABC234',
        META,
      );

      expect(result).toEqual({ screenId: unlocked.id, bound: true });
      // Token minted + owner stamped in the SAME save (CK satisfied).
      expect(saveMock).toHaveBeenCalledTimes(1);
      const saved = saveMock.mock.calls[0][0] as Screen;
      expect(saved.tokenHash).not.toBeNull();
      expect(saved.createdByUserId).toBe('user-1');
      expect(pairing.stashClaim).toHaveBeenCalledTimes(1);
      // The mutual-confirmation path is never touched when the flag is off.
      expect(pairing.stashVerificationPhrase).not.toHaveBeenCalled();
    });
  });

  describe('flag ON — phase 1 (pair-device) defers the token', () => {
    it('returns a phrase, stashes it, and writes NO token (tokenHash stays null)', async () => {
      const unlocked = buildScreen();
      const pairing = {
        consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-ON' })),
        stashVerificationPhrase: jest.fn(async () => undefined),
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(unlocked, {
        requireConfirmation: true,
        pairing,
      });

      const result = await svc.bindDevice(
        'org-1',
        'user-1',
        unlocked.id,
        'ABC234',
        META,
      );

      expect(result).toEqual({
        screenId: unlocked.id,
        bound: false,
        verification: {
          deviceId: 'dev-ON',
          phrase: expect.stringMatching(/^[A-Z]+-[A-Z]+-\d{2}$/),
        },
      });
      // CRITICAL: phase 1 NEVER writes the screen row — no tokenHash before
      // confirm (CK_screens_no_token_without_owner respected).
      expect(saveMock).not.toHaveBeenCalled();
      expect(unlocked.tokenHash).toBeNull();
      expect(unlocked.createdByUserId).toBeNull();
      // Phrase stashed for the deviceId; no claim minted yet.
      expect(pairing.stashVerificationPhrase).toHaveBeenCalledWith(
        'dev-ON',
        result.bound === false ? result.verification.phrase : '',
      );
      expect(pairing.stashClaim).not.toHaveBeenCalled();
    });
  });

  describe('flag ON — phase 2 (confirm-binding)', () => {
    it('mints the token + owner in ONE save only with a live phrase (CK satisfied)', async () => {
      const unlocked = buildScreen();
      const pairing = {
        consumeVerificationPhrase: jest.fn(async () => true), // a live phrase
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(unlocked, {
        requireConfirmation: true,
        pairing,
      });

      const result = await svc.confirmBinding(
        'org-1',
        'user-1',
        unlocked.id,
        'dev-ON',
        META,
      );

      expect(result).toEqual({ screenId: unlocked.id, bound: true });
      expect(pairing.consumeVerificationPhrase).toHaveBeenCalledWith('dev-ON');
      // tokenHash AND createdByUserId set together in a single save.
      expect(saveMock).toHaveBeenCalledTimes(1);
      const saved = saveMock.mock.calls[0][0] as Screen;
      expect(saved.tokenHash).not.toBeNull();
      expect(saved.createdByUserId).toBe('user-1');
      expect(saved.tokenIssuedAt).not.toBeNull();
      // The token bundle is stashed for the polling device.
      expect(pairing.stashClaim).toHaveBeenCalledTimes(1);
    });

    it('within the paired cap: completeBind asserts quota, then mints the token', async () => {
      const unlocked = buildScreen();
      const pairing = {
        consumeVerificationPhrase: jest.fn(async () => true),
        stashClaim: jest.fn(async () => undefined),
      };
      const screenQuota = {
        assertCanPairWithinQuota: jest.fn(async () => undefined), // under cap
        countPairedDisplays: jest.fn(async () => 0),
      };
      const { svc, saveMock } = makeService(unlocked, {
        requireConfirmation: true,
        pairing,
        screenQuota,
      });

      const result = await svc.confirmBinding(
        'org-1',
        'user-1',
        unlocked.id,
        'dev-OK',
        META,
      );

      expect(result).toEqual({ screenId: unlocked.id, bound: true });
      // The quota gate ran (in the mint transaction) BEFORE the token was saved.
      expect(screenQuota.assertCanPairWithinQuota).toHaveBeenCalledTimes(1);
      expect(saveMock).toHaveBeenCalledTimes(1);
      const saved = saveMock.mock.calls[0][0] as Screen;
      expect(saved.tokenHash).not.toBeNull();
    });

    it('over the paired cap: completeBind throws PlanLimitError and mints NO token', async () => {
      const unlocked = buildScreen();
      const pairing = {
        consumeVerificationPhrase: jest.fn(async () => true),
        stashClaim: jest.fn(async () => undefined),
      };
      // The cap is full — the quota gate throws the structured Forbidden payload.
      const planLimit: PlanLimitError = {
        code: 'PLAN_LIMIT_EXCEEDED',
        limit: 1,
        current: 1,
        plan: BillingPlan.FREE,
        kind: 'screens',
        upgradePath: '/billing?suggested=starter',
      };
      const screenQuota = {
        assertCanPairWithinQuota: jest.fn(async () => {
          throw new ForbiddenException(planLimit);
        }),
        countPairedDisplays: jest.fn(async () => 1),
      };
      const { svc, saveMock } = makeService(unlocked, {
        requireConfirmation: true,
        pairing,
        screenQuota,
      });

      await expect(
        svc.confirmBinding('org-1', 'user-1', unlocked.id, 'dev-cap', META),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // The cap rejection surfaces verbatim and NO token is ever written.
      expect(screenQuota.assertCanPairWithinQuota).toHaveBeenCalledTimes(1);
      expect(saveMock).not.toHaveBeenCalled();
      expect(unlocked.tokenHash).toBeNull();
      expect(pairing.stashClaim).not.toHaveBeenCalled();
    });

    it('rejects with 409 and mints NO token when no live phrase exists', async () => {
      const unlocked = buildScreen();
      const pairing = {
        consumeVerificationPhrase: jest.fn(async () => false), // expired / never started
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(unlocked, {
        requireConfirmation: true,
        pairing,
      });

      await expect(
        svc.confirmBinding('org-1', 'user-1', unlocked.id, 'dev-ghost', META),
      ).rejects.toBeInstanceOf(ConflictException);

      // No token ever written on the rejection path.
      expect(saveMock).not.toHaveBeenCalled();
      expect(pairing.stashClaim).not.toHaveBeenCalled();
    });

    it('rejects with 409 (and drops the stale phrase) when the screen is already paired', async () => {
      const alreadyPaired = buildScreen({
        tokenHash: 'sha256-of-existing-token',
        createdByUserId: 'someone-else',
        status: ScreenStatus.ONLINE,
      });
      const pairing = {
        consumeVerificationPhrase: jest.fn(async () => true),
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(alreadyPaired, {
        requireConfirmation: true,
        pairing,
      });

      await expect(
        svc.confirmBinding('org-1', 'user-1', alreadyPaired.id, 'dev-late', META),
      ).rejects.toBeInstanceOf(ConflictException);

      // The now-stale phrase is dropped so it can't be confirmed later.
      expect(pairing.consumeVerificationPhrase).toHaveBeenCalledWith('dev-late');
      // The existing pairing is never overwritten.
      expect(saveMock).not.toHaveBeenCalled();
      expect(pairing.stashClaim).not.toHaveBeenCalled();
    });
  });

  describe('ADR 172 — adopt-on-pair (sample screens)', () => {
    let logSpy: jest.SpyInstance;

    beforeEach(() => {
      logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    });
    afterEach(() => {
      logSpy.mockRestore();
    });

    /** Every `logger.log` line emitted across the spied Logger, flattened. */
    function loggedLines(): string[] {
      return logSpy.mock.calls.map((args: unknown[]) => String(args[0]));
    }

    it('binding a device to a SAMPLE screen flips isSample to false in the SAME save as the token mint, and logs the adoption', async () => {
      const sample = buildScreen({ isSample: true });
      const pairing = {
        consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-adopt' })),
        stashVerificationPhrase: jest.fn(async () => undefined),
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(sample, {
        requireConfirmation: false,
        pairing,
      });

      const result = await svc.bindDevice(
        'org-1',
        'user-1',
        sample.id,
        'ABC234',
        META,
      );

      expect(result).toEqual({ screenId: sample.id, bound: true });
      // ONE save carries the promotion AND the mint together — a paired sample
      // can never persist (quota loophole + Clear-samples footgun closed).
      expect(saveMock).toHaveBeenCalledTimes(1);
      const saved = saveMock.mock.calls[0][0] as Screen;
      expect(saved.isSample).toBe(false);
      expect(saved.tokenHash).not.toBeNull();
      expect(saved.createdByUserId).toBe('user-1');
      // The adoption is logged (screen id + org, no token material).
      const adoptionLine = loggedLines().find((l) =>
        l.includes('event=screen_sample_adopted_on_pair'),
      );
      expect(adoptionLine).toBeDefined();
      expect(adoptionLine).toContain('screen_id=' + sample.id);
      expect(adoptionLine).toContain('org_id=org-1');
      expect(adoptionLine).not.toContain(String(saved.tokenHash));
    });

    it('an at-cap org is REFUSED when pairing its sample screen — adoption never bypasses the paired-display quota', async () => {
      const sample = buildScreen({ isSample: true });
      const pairing = {
        consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-cap' })),
        stashVerificationPhrase: jest.fn(async () => undefined),
        stashClaim: jest.fn(async () => undefined),
      };
      const planLimit: PlanLimitError = {
        code: 'PLAN_LIMIT_EXCEEDED',
        limit: 1,
        current: 1,
        plan: BillingPlan.FREE,
        kind: 'screens',
        upgradePath: '/billing?suggested=starter',
      };
      const screenQuota = {
        assertCanPairWithinQuota: jest.fn(async () => {
          throw new ForbiddenException(planLimit);
        }),
        countPairedDisplays: jest.fn(async () => 1),
      };
      const { svc, saveMock } = makeService(sample, {
        requireConfirmation: false,
        pairing,
        screenQuota,
      });

      await expect(
        svc.bindDevice('org-1', 'user-1', sample.id, 'ABC234', META),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // The gate ran, nothing was written, and the screen is STILL a sample —
      // the refusal leaves the row exactly as it was.
      expect(screenQuota.assertCanPairWithinQuota).toHaveBeenCalledTimes(1);
      expect(saveMock).not.toHaveBeenCalled();
      expect(sample.isSample).toBe(true);
      expect(sample.tokenHash).toBeNull();
      expect(
        loggedLines().some((l) => l.includes('event=screen_sample_adopted_on_pair')),
      ).toBe(false);
    });

    it('binding a REAL screen is unchanged — no adoption log, isSample stays false', async () => {
      const real = buildScreen({ isSample: false });
      const pairing = {
        consumeDeviceCode: jest.fn(async () => ({ deviceId: 'dev-real' })),
        stashVerificationPhrase: jest.fn(async () => undefined),
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(real, {
        requireConfirmation: false,
        pairing,
      });

      const result = await svc.bindDevice(
        'org-1',
        'user-1',
        real.id,
        'ABC234',
        META,
      );

      expect(result).toEqual({ screenId: real.id, bound: true });
      const saved = saveMock.mock.calls[0][0] as Screen;
      expect(saved.isSample).toBe(false);
      expect(saved.tokenHash).not.toBeNull();
      // No adoption event for a screen that was never a sample.
      expect(
        loggedLines().some((l) => l.includes('event=screen_sample_adopted_on_pair')),
      ).toBe(false);
    });

    it('the confirmed bind (phase 2) adopts a sample screen too — completeBind is the shared tail', async () => {
      const sample = buildScreen({ isSample: true });
      const pairing = {
        consumeVerificationPhrase: jest.fn(async () => true),
        stashClaim: jest.fn(async () => undefined),
      };
      const { svc, saveMock } = makeService(sample, {
        requireConfirmation: true,
        pairing,
      });

      const result = await svc.confirmBinding(
        'org-1',
        'user-1',
        sample.id,
        'dev-confirm-adopt',
        META,
      );

      expect(result).toEqual({ screenId: sample.id, bound: true });
      const saved = saveMock.mock.calls[0][0] as Screen;
      expect(saved.isSample).toBe(false);
      expect(saved.tokenHash).not.toBeNull();
      expect(
        loggedLines().some((l) => l.includes('event=screen_sample_adopted_on_pair')),
      ).toBe(true);
    });
  });
});
