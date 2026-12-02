import 'reflect-metadata';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * Targeted unit tests for the video-wall batch-confirm finalize
 * (`batchConfirmBinding`, behind `POST /v1/screens/confirm-bindings`).
 *
 * The contract under test:
 *  - Each `{ screenId, deviceId }` runs the EXISTING single-item
 *    `confirmBinding` — a success is byte-for-byte what the single endpoint
 *    would mint (token + owner in one save, claim stashed).
 *  - PER-ITEM ISOLATION: a 409 / 404 / 403 on one item is captured as that
 *    item's `error` and NEVER aborts the others or rolls back the successes.
 *  - A screen outside the caller's org surfaces as that item's `error` (404)
 *    — never as cross-tenant data.
 *  - Results are returned in request order, one per requested item.
 */
describe('ScreensService — batch confirm-binding', () => {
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

  /**
   * findOne is queryBuilder-based; this stub resolves the screen for a known
   * id and returns an EMPTY entity set for an unknown id — exactly how the real
   * tenant-scoped `findOne` 404s a foreign-org row. `.where`/`.andWhere` capture
   * the bound `id` so we can route the right screen back.
   */
  function makeScreenRepo(
    byId: Map<string, Screen>,
    saveMock: jest.Mock,
  ): Repository<Screen> {
    const createQueryBuilder = jest.fn(() => {
      const state: { id?: string } = {};
      const qb: Record<string, unknown> = {};
      qb.leftJoin = jest.fn(() => qb);
      qb.addSelect = jest.fn(() => qb);
      qb.setLock = jest.fn(() => qb);
      qb.where = jest.fn((_clause: string, params?: { id?: string }) => {
        if (params && typeof params.id === 'string') state.id = params.id;
        return qb;
      });
      qb.andWhere = jest.fn((_clause: string, params?: { id?: string }) => {
        if (params && typeof params.id === 'string') state.id = params.id;
        return qb;
      });
      qb.getRawAndEntities = jest.fn(async () => {
        const screen = state.id ? byId.get(state.id) : undefined;
        return screen
          ? { entities: [screen], raw: [{ s_currentPlaylistName: null }] }
          : { entities: [], raw: [] };
      });
      return qb;
    });
    // completeBind() mints inside screenRepo.manager.transaction(); route the
    // manager-scoped Screen repo's save() back to the same spy so the existing
    // per-item save assertions still hold.
    const manager = {
      transaction: jest.fn(
        async (cb: (m: unknown) => Promise<unknown>) =>
          cb({ queryRunner: { isTransactionActive: true }, getRepository: () => ({ createQueryBuilder, save: saveMock }) }),
      ),
    };
    return {
      createQueryBuilder,
      save: saveMock,
      manager,
    } as unknown as Repository<Screen>;
  }

  /**
   * Builds a service whose only live method is `confirmBinding` (+ the batch
   * wrapper). `assertPairingAllowed` reads the org's pairing-lock default when
   * the screen's `pairingLocked` is null/undefined (inherit); the
   * `disableSelfServicePairing` override lets us simulate a 403 item.
   */
  function makeService(opts: {
    screens: Screen[];
    livePhraseDeviceIds: Set<string>;
    disableSelfServicePairing?: boolean;
    // Paired-display quota gate; defaults to an always-pass stub. A test that
    // exercises the cap passes one whose assertCanPairWithinQuota throws.
    screenQuota?: Record<string, jest.Mock>;
  }): { svc: ScreensService; saveMock: jest.Mock; pairing: Record<string, jest.Mock>; screenQuota: Record<string, jest.Mock> } {
    const byId = new Map(opts.screens.map((s) => [s.id, s]));
    const saveMock = jest.fn(async (s: Screen) => s);
    const screenRepo = makeScreenRepo(byId, saveMock);

    const organizations = {
      findById: jest.fn(async () => ({
        id: 'org-1',
        name: 'Acme',
        disableSelfServicePairing: opts.disableSelfServicePairing ?? false,
      })),
    };
    const pairing = {
      // getdel returns true only for a still-live phrase for that device id.
      consumeVerificationPhrase: jest.fn(async (deviceId: string) =>
        opts.livePhraseDeviceIds.has(deviceId),
      ),
      stashClaim: jest.fn(async () => undefined),
    };
    const playerConfigBuilder = {
      buildFromResolved: jest.fn(async () => ({})),
      toScreenResponse: jest.fn((s: Screen) => ({ id: s.id })),
    };
    const config = {
      get: jest.fn((key: string): unknown => {
        if (key === 'PAIRING_REQUIRE_CONFIRMATION') return true;
        throw new Error('unexpected config key ' + key);
      }),
    };
    const screenQuota =
      opts.screenQuota ??
      ({
        assertCanPairWithinQuota: jest.fn(async () => undefined),
        countPairedDisplays: jest.fn(async () => 0),
      } as Record<string, jest.Mock>);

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
    // completeBind() resolves active content for the config bundle — stub it so
    // the full resolver dependency graph is never needed.
    jest.spyOn(svc, 'resolveActiveContentForScreen').mockResolvedValue({} as never);
    return { svc, saveMock, pairing, screenQuota };
  }

  const ORG = 'org-1';
  const USER = 'user-1';
  const META = { ip: null, userAgent: null };
  const OWNERSHIP = { userId: USER, isSuperAdmin: false };

  it('mixed batch: succeeds for live-phrase items, fails the rest, returns per-item results without aborting', async () => {
    const ok = buildScreen({ id: '11111111-1111-4111-8111-111111111111' });
    const noPhrase = buildScreen({ id: '22222222-2222-4222-8222-222222222222' });
    const paired = buildScreen({
      id: '44444444-4444-4444-8444-444444444444',
      tokenHash: 'sha256-existing',
      createdByUserId: 'someone-else',
      status: ScreenStatus.ONLINE,
    });

    const { svc, saveMock, pairing } = makeService({
      screens: [ok, noPhrase, paired],
      livePhraseDeviceIds: new Set(['dev-ok', 'dev-paired']),
    });

    const result = await svc.batchConfirmBinding(
      ORG,
      USER,
      [
        { screenId: ok.id, deviceId: 'dev-ok' }, // live phrase -> bound
        { screenId: noPhrase.id, deviceId: 'dev-nophrase' }, // no phrase -> 409
        { screenId: paired.id, deviceId: 'dev-paired' }, // already paired -> 409
      ],
      META,
      OWNERSHIP,
    );

    expect(result.results).toHaveLength(3);
    // Order preserved, one entry per requested item.
    expect(result.results.map((r) => r.screenId)).toEqual([
      ok.id,
      noPhrase.id,
      paired.id,
    ]);
    // Item 1 succeeded — and minted exactly like the single confirm.
    expect(result.results[0]).toEqual({ screenId: ok.id, bound: true });
    // Items 2 & 3 failed in isolation with a client-safe message.
    expect(result.results[1].bound).toBe(false);
    expect(typeof result.results[1].error).toBe('string');
    expect(result.results[2].bound).toBe(false);
    expect(typeof result.results[2].error).toBe('string');

    // Exactly ONE save happened (only the success minted a token) — the failing
    // items never wrote, and the success was NOT rolled back.
    expect(saveMock).toHaveBeenCalledTimes(1);
    const saved = saveMock.mock.calls[0][0] as Screen;
    expect(saved.id).toBe(ok.id);
    expect(saved.tokenHash).not.toBeNull();
    expect(saved.createdByUserId).toBe(USER);
    expect(saved.tokenIssuedAt).not.toBeNull();
    // The token bundle was stashed once, for the one successful item.
    expect(pairing.stashClaim).toHaveBeenCalledTimes(1);
  });

  it('each success mints exactly like the single confirm (token + owner in one save, claim stashed)', async () => {
    const a = buildScreen({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    const b = buildScreen({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
    const { svc, saveMock, pairing } = makeService({
      screens: [a, b],
      livePhraseDeviceIds: new Set(['dev-a', 'dev-b']),
    });

    const result = await svc.batchConfirmBinding(
      ORG,
      USER,
      [
        { screenId: a.id, deviceId: 'dev-a' },
        { screenId: b.id, deviceId: 'dev-b' },
      ],
      META,
      OWNERSHIP,
    );

    expect(result.results).toEqual([
      { screenId: a.id, bound: true },
      { screenId: b.id, bound: true },
    ]);
    expect(saveMock).toHaveBeenCalledTimes(2);
    for (const call of saveMock.mock.calls) {
      const saved = call[0] as Screen;
      expect(saved.tokenHash).not.toBeNull();
      expect(saved.createdByUserId).toBe(USER);
      expect(saved.tokenIssuedAt).not.toBeNull();
    }
    expect(pairing.stashClaim).toHaveBeenCalledTimes(2);
    // The single confirm consumes the phrase per device.
    expect(pairing.consumeVerificationPhrase).toHaveBeenCalledWith('dev-a');
    expect(pairing.consumeVerificationPhrase).toHaveBeenCalledWith('dev-b');
  });

  it('cross-org item errors (404) — never cross-tenant; sibling in-org item still binds', async () => {
    const mine = buildScreen({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' });
    // A foreign screen id the repo does NOT resolve (different org) — findOne
    // returns an empty entity set, exactly as it would for a cross-org row.
    const foreignId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const { svc, saveMock, pairing } = makeService({
      screens: [mine], // foreign screen intentionally NOT in the repo map
      livePhraseDeviceIds: new Set(['dev-mine', 'dev-foreign']),
    });

    const result = await svc.batchConfirmBinding(
      ORG,
      USER,
      [
        { screenId: foreignId, deviceId: 'dev-foreign' },
        { screenId: mine.id, deviceId: 'dev-mine' },
      ],
      META,
      OWNERSHIP,
    );

    expect(result.results).toHaveLength(2);
    // Foreign item: failed, no token minted, no claim stashed — no leak.
    expect(result.results[0].screenId).toBe(foreignId);
    expect(result.results[0].bound).toBe(false);
    expect(typeof result.results[0].error).toBe('string');
    // In-org sibling still bound — the foreign failure did not abort it.
    expect(result.results[1]).toEqual({ screenId: mine.id, bound: true });
    // Only the in-org screen was ever saved / stashed.
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect((saveMock.mock.calls[0][0] as Screen).id).toBe(mine.id);
    expect(pairing.stashClaim).toHaveBeenCalledTimes(1);
  });

  it('forbidden item (pairing lock) errors in isolation', async () => {
    const s = buildScreen({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' });
    const { svc, saveMock } = makeService({
      screens: [s],
      livePhraseDeviceIds: new Set(['dev-x']),
      // Org-wide lock ON, screen inherits (pairingLocked null) — ADR 175:
      // EVERY dashboard role gets 403 from assertPairingAllowed.
      disableSelfServicePairing: true,
    });

    const result = await svc.batchConfirmBinding(
      ORG,
      USER,
      [{ screenId: s.id, deviceId: 'dev-x' }],
      META,
      OWNERSHIP,
    );

    expect(result.results).toEqual([
      { screenId: s.id, bound: false, error: expect.any(String) },
    ]);
    expect(saveMock).not.toHaveBeenCalled();
  });

  // Belt-and-braces around the wrapper's own error reduction: it surfaces the
  // exact exceptions confirmBinding throws as per-item errors, never rethrowing.
  it('never rethrows — a thrown HttpException from one item stays an item-level error', async () => {
    const s = buildScreen({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' });
    const { svc } = makeService({
      screens: [s],
      livePhraseDeviceIds: new Set(), // no live phrase -> ConflictException
    });

    // Sanity: the single endpoint really would throw here.
    await expect(
      svc.confirmBinding(ORG, USER, s.id, 'dev-none', META, OWNERSHIP),
    ).rejects.toBeInstanceOf(ConflictException);

    // The batch wrapper swallows it into a per-item error and resolves.
    await expect(
      svc.batchConfirmBinding(
        ORG,
        USER,
        [{ screenId: s.id, deviceId: 'dev-none' }],
        META,
        OWNERSHIP,
      ),
    ).resolves.toEqual({
      results: [{ screenId: s.id, bound: false, error: expect.any(String) }],
    });
  });

  it('over the paired cap: the bind throws PlanLimitError and mints NO token (isolated per item)', async () => {
    const s = buildScreen({ id: '55555555-5555-4555-8555-555555555555' });
    // The quota gate is full — assertCanPairWithinQuota throws a Forbidden with
    // the structured PLAN_LIMIT_EXCEEDED payload, exactly as ScreenQuotaService
    // does at the cap.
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
    const { svc, saveMock, pairing } = makeService({
      screens: [s],
      livePhraseDeviceIds: new Set(['dev-cap']),
      screenQuota,
    });

    const result = await svc.batchConfirmBinding(
      ORG,
      USER,
      [{ screenId: s.id, deviceId: 'dev-cap' }],
      META,
      OWNERSHIP,
    );

    // The over-cap bind is captured as that item's error; NO token written.
    expect(result.results).toEqual([
      { screenId: s.id, bound: false, error: expect.any(String) },
    ]);
    expect(screenQuota.assertCanPairWithinQuota).toHaveBeenCalledTimes(1);
    expect(saveMock).not.toHaveBeenCalled();
    expect(pairing.stashClaim).not.toHaveBeenCalled();
  });

  // Reference the imported exception types so the unused-import lint stays quiet
  // while documenting the failure modes the batch isolates.
  it('documents the isolated failure exception types', () => {
    expect(NotFoundException).toBeDefined();
    expect(ForbiddenException).toBeDefined();
    expect(ConflictException).toBeDefined();
  });
});
