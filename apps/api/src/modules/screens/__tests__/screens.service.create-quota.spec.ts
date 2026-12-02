import 'reflect-metadata';
import { OrgPlan, ScreenOrientation } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import {
  ScreensService,
  type ScreenOwnershipScope,
} from '../screens.service';
import type { CreateScreenDto } from '../dto/create-screen.dto';

/**
 * Quota model INVERTED: creating an UNPAIRED draft is now FREE. The plan screen
 * cap counts PAIRED displays and is enforced at PAIR/BIND time
 * (ScreenQuotaService), NOT at create. So `create()` must NEVER throw on quota —
 * an org can stamp out arbitrarily many unpaired drafts even on a 1-screen plan;
 * the cap only bites when those drafts are paired (covered by the bind/pair
 * specs and screen-quota.service.spec.ts).
 *
 * `create()` still takes the per-org advisory lock — but only to serialize
 * auto-derived slug-collision retries, NOT for a cap check (there is none). The
 * first test proves the lock is still wired; the second proves create is now
 * quota-free past the plan limit.
 */
const ORG = 'org-1';
const dto: CreateScreenDto = {
  name: 'Lobby',
  orientation: ScreenOrientation.LANDSCAPE,
} as CreateScreenDto;

function makeService(
    opts: { disableSelfServicePairing?: boolean } = {},
  ): {
    svc: ScreensService;
    advisoryCalls: Array<{ sql: string; params: unknown[] }>;
    countMock: jest.Mock;
    saveMock: jest.Mock;
    issueMock: jest.Mock;
  } {
    const advisoryCalls: Array<{ sql: string; params: unknown[] }> = [];
    // No cap check runs inside create() any more — if anything ever calls
    // count() on the create path this mock makes that visible (it must stay 0).
    const countMock = jest.fn(async () => 0);
    let seq = 0;
    const saveMock = jest.fn(async (entity: Screen) => ({
      ...entity,
      id:
        '99999999-9999-4999-8999-99999999900' + String((seq += 1)).slice(-1),
    }));

    const txRepo = {
      count: countMock,
      create: jest.fn((e: Partial<Screen>) => e as Screen),
    };
    const txManager = {
      query: jest.fn(async (sql: string, params: unknown[]) => {
        advisoryCalls.push({ sql, params });
        return [];
      }),
      getRepository: jest.fn(() => txRepo),
      transaction: jest.fn(
        async (cb: (inner: unknown) => Promise<Screen>) =>
          cb({ getRepository: () => ({ save: saveMock }) }),
      ),
    };

    const screenRepo = {
      manager: {
        transaction: jest.fn(async (cb: (m: unknown) => Promise<Screen | null>) =>
          cb(txManager),
        ),
      },
    } as unknown as Repository<Screen>;

    // A FREE org with a 1-screen cap — under the OLD model the 2nd create would
    // throw; under the NEW model creates are unbounded (cap is at pair time).
    const organizations = {
      findById: jest.fn(async () => ({
        id: ORG,
        plan: OrgPlan.FREE,
        screenAddonQuantity: 0,
        limits: null,
        // ADR 175 mint gate: create() reads the org-wide pairing lock.
        disableSelfServicePairing: opts.disableSelfServicePairing ?? false,
      })),
    } as unknown as never;

    const sites = {
      resolveDefaultSiteId: jest.fn(
        async () => '11111111-1111-4111-8111-111111111111',
      ),
      findEntityForOrg: jest.fn(async () => null),
    } as unknown as never;

    const issueMock = jest.fn(async () => ({
      code: 'TEST-CODE',
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    }));
    const pairing = { issue: issueMock } as unknown as never;

    const svc = new ScreensService(
      screenRepo,
      {} as never, // videoWallRepo
      organizations,
      sites,
      pairing,
      {} as never, // gateway
      {} as never, // playlistsLookup
      {} as never, // schedulesLookup
      {} as never, // scheduleResolver
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      {} as never, // config
      {} as never, // alertRepo
      // pairingBurstAlert + screenQuota are @Optional() and intentionally
      // omitted — create() does NO quota work, so screenQuota is never touched.
    );
    return { svc, advisoryCalls, countMock, saveMock, issueMock };
}

describe('ScreensService.create — drafts are free; no quota check', () => {
  it('takes the per-org advisory lock (slug serialization) and inserts — no cap query', async () => {
    const { svc, advisoryCalls, countMock, saveMock, issueMock } = makeService();

    const result = await svc.create(ORG, dto, 'actor-user');

    // The advisory lock is still taken, keyed on the org id.
    expect(advisoryCalls).toHaveLength(1);
    expect(advisoryCalls[0].sql).toContain('pg_advisory_xact_lock');
    expect(advisoryCalls[0].params).toEqual([expect.any(Number), ORG]);
    // No cap query runs on the create path any more.
    expect(countMock).not.toHaveBeenCalled();
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(issueMock).toHaveBeenCalledTimes(1);
    expect(result.screen.id).toMatch(/^9{8}-9999-4999-8999-/);
  });

  it('NEVER throws on quota — a 1-cap FREE org can create many unpaired drafts', async () => {
    const { svc, saveMock } = makeService();

    // Three creates on a cap-1 org: under the old create-time cap the 2nd would
    // have thrown ForbiddenException. They must all succeed now (drafts free).
    await expect(svc.create(ORG, dto, 'u')).resolves.toBeDefined();
    await expect(svc.create(ORG, dto, 'u')).resolves.toBeDefined();
    await expect(svc.create(ORG, dto, 'u')).resolves.toBeDefined();

    expect(saveMock).toHaveBeenCalledTimes(3);
  });
});

/**
 * ADR 175 — create()'s pairing-code mint is gated by the EFFECTIVE org lock.
 * A new screen has no per-screen `pairingLocked` override yet, so the org
 * default (`disableSelfServicePairing`) IS the effective value. Under lock a
 * gated caller still gets the screen row, but NO code is minted and the
 * response carries `pairing: null` — otherwise an EDITOR could sidestep
 * `assertPairingAllowed` during a lockdown by creating a fresh screen and
 * attaching a rogue device through the unauthenticated player `pair()`.
 * SUPER_ADMIN keeps minting (mirrors assertPairingAllowed's bypass).
 */
describe('ScreensService.create — ADR 175 pairing-lock mint gate', () => {
  function ownership(
    userId: string,
    isSuperAdmin = false,
  ): ScreenOwnershipScope {
    return { userId, isSuperAdmin };
  }

  it('org lock ON: creates the screen but does NOT mint — pairing is null', async () => {
    const { svc, saveMock, issueMock } = makeService({
      disableSelfServicePairing: true,
    });

    const result = await svc.create(ORG, dto, 'editor-1', ownership('editor-1'));

    // The screen row is still created…
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(result.screen.id).toMatch(/^9{8}-9999-4999-8999-/);
    // …but the mint was suppressed end to end.
    expect(issueMock).not.toHaveBeenCalled();
    expect(result.pairing).toBeNull();
  });

  it('org lock OFF: unchanged — mints and returns the challenge', async () => {
    const { svc, saveMock, issueMock } = makeService({
      disableSelfServicePairing: false,
    });

    const result = await svc.create(ORG, dto, 'editor-1', ownership('editor-1'));

    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(issueMock).toHaveBeenCalledTimes(1);
    expect(result.pairing).toEqual({
      code: 'TEST-CODE',
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
  });

  it('SUPER_ADMIN under org lock still mints (assertPairingAllowed bypass parity)', async () => {
    const { svc, issueMock } = makeService({
      disableSelfServicePairing: true,
    });

    const result = await svc.create(
      ORG,
      dto,
      'super-1',
      ownership('super-1', true),
    );

    expect(issueMock).toHaveBeenCalledTimes(1);
    expect(result.pairing).toEqual({
      code: 'TEST-CODE',
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
  });
});
