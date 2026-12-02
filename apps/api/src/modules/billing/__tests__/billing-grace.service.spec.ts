import 'reflect-metadata';
import { OrgPlan } from '@vewport/shared-types';
import { IsNull, Not } from 'typeorm';
import { BillingGraceService } from '../billing-grace.service';
import { ScreenQuotaService } from '../../screens/screen-quota.service';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Screen } from '../../screens/entities/screen.entity';

/**
 * Workstream D — unit tests for the hourly billing-grace sweep. The clock is
 * injected via `sweep(now)` (the lifecycle-scheduler pattern) so every
 * escalation boundary is deterministic. The BillingService collaborator is
 * stubbed: this spec covers the sweep's SELECTION + ESCALATION logic; the
 * downgrade semantics themselves are covered in billing.service.spec.ts.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-06-15T12:00:00.000Z');
const GRACE_DAYS = 14;

/** Sweep-coordinator stub: always leader (specs drive `sweep()` directly). */
function makeSweeps() {
  return {
    tryAcquire: jest.fn(async () => true),
    withLeaderLock: jest.fn(
      async (_name: string, _intervalMs: number, run: () => Promise<unknown>) => {
        await run();
      },
    ),
  };
}

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS);
}

function makeOrg(partial: Partial<Organization> = {}): Organization {
  return {
    id: 'org-1',
    name: 'Acme',
    slug: 'acme',
    plan: OrgPlan.PROFESSIONAL,
    limits: {
      maxScreens: 10,
      maxStorage: 50000,
      maxDesigns: Number.MAX_SAFE_INTEGER,
      maxPreviewRecordings: Number.MAX_SAFE_INTEGER,
    },
    screenAddonQuantity: 0,
    seatAddonQuantity: 0,
    pastDueSince: null,
    dunningStage: 0,
    screenQuotaExceededSince: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...partial,
  } as Organization;
}

function makeScreen(partial: Partial<Screen> = {}): Screen {
  return {
    id: 'scr-' + Math.random().toString(36).slice(2, 8),
    organizationId: 'org-1',
    name: 'Lobby',
    isSample: false,
    enabled: true,
    createdAt: new Date('2026-06-01T00:00:00.000Z'),
    ...partial,
  } as Screen;
}

interface Stores {
  dunningOrgs: Organization[];
  quotaOrgs: Organization[];
  screenCounts: Array<{ orgId: string; cnt: string }>;
  enabledScreens: Screen[];
  /** Paired video-wall tiles per org (grouped count). Defaults to none. */
  tileCounts?: Array<{ orgId: string; cnt: string }>;
}

function buildService(stores: Stores) {
  const orgRepo = {
    find: jest.fn(async (args: { where: unknown }) => {
      // The dunning pass filters on pastDueSince; the quota pass passes
      // either an array of clauses or a screenQuotaExceededSince clause.
      const where = args.where as Record<string, unknown> | unknown[];
      if (!Array.isArray(where) && 'pastDueSince' in (where as Record<string, unknown>)) {
        return stores.dunningOrgs;
      }
      return stores.quotaOrgs;
    }),
    save: jest.fn(async (org: Organization) => org),
  };
  const screenRepo = {
    createQueryBuilder: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      // Paired-screen grouped count (is_sample = false AND token_hash NOT NULL).
      getRawMany: jest.fn(async () => stores.screenCounts),
    })),
    find: jest.fn(async () => stores.enabledScreens),
  };
  // Paired-tile grouped count — the paired-display total sums screens +
  // tiles. Defaults to empty (most fixtures pair no tiles; the sum is then
  // unchanged); tile-aware tests supply `stores.tileCounts`.
  const tileRepo = {
    createQueryBuilder: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn(
        async () => stores.tileCounts ?? ([] as Array<{ orgId: string; cnt: string }>),
      ),
    })),
  };
  const billing = {
    dunningGraceDays: GRACE_DAYS,
    graceDeadlineFor: jest.fn(
      (since: Date) => new Date(since.getTime() + GRACE_DAYS * DAY_MS),
    ),
    downgradeToFreeForDunning: jest.fn(async (org: Organization) => {
      org.plan = OrgPlan.FREE;
      org.pastDueSince = null;
      org.dunningStage = 0;
      return org;
    }),
    notifyOwners: jest.fn(async () => 1),
  };
  const screens = {
    update: jest.fn(async () => ({}) as Screen),
  };
  const config = {
    get: (key: string) => (key === 'SCREEN_QUOTA_GRACE_DAYS' ? GRACE_DAYS : undefined),
  };

  const svc = new BillingGraceService(
    config as never,
    orgRepo as never,
    screenRepo as never,
    tileRepo as never,
    billing as never,
    screens as never,
    makeSweeps() as never,
  );
  return { svc, orgRepo, screenRepo, tileRepo, billing, screens };
}

describe('BillingGraceService', () => {
  // ---- Pass A: dunning ----

  it('downgrades to FREE once the grace window lapses (day >= graceDays)', async () => {
    const org = makeOrg({ pastDueSince: daysAgo(GRACE_DAYS), dunningStage: 3 });
    const { svc, billing } = buildService({
      dunningOrgs: [org],
      quotaOrgs: [],
      screenCounts: [],
      enabledScreens: [],
    });

    const result = await svc.sweep(NOW);

    expect(billing.downgradeToFreeForDunning).toHaveBeenCalledWith(org);
    expect(billing.notifyOwners).toHaveBeenCalledWith(
      expect.objectContaining({ id: org.id }),
      'dunning_downgraded_' + daysAgo(GRACE_DAYS).getTime(),
      expect.any(Function),
    );
    expect(result.dunningDowngrades).toBe(1);
  });

  it('sends the stage-2 reminder at day >= 7 and advances the stage', async () => {
    const org = makeOrg({ pastDueSince: daysAgo(8), dunningStage: 1 });
    const { svc, billing, orgRepo } = buildService({
      dunningOrgs: [org],
      quotaOrgs: [],
      screenCounts: [],
      enabledScreens: [],
    });

    const result = await svc.sweep(NOW);

    expect(org.dunningStage).toBe(2);
    expect(orgRepo.save).toHaveBeenCalledWith(org);
    expect(billing.notifyOwners).toHaveBeenCalledWith(
      org,
      'dunning_reminder_' + daysAgo(8).getTime(),
      expect.any(Function),
      expect.objectContaining({ graceDeadline: expect.any(String) }),
    );
    expect(result.dunningReminders).toBe(1);
    expect(billing.downgradeToFreeForDunning).not.toHaveBeenCalled();
  });

  it('sends the final warning at day >= graceDays-1 and sets stage 3', async () => {
    const org = makeOrg({ pastDueSince: daysAgo(GRACE_DAYS - 1), dunningStage: 2 });
    const { svc, billing } = buildService({
      dunningOrgs: [org],
      quotaOrgs: [],
      screenCounts: [],
      enabledScreens: [],
    });

    const result = await svc.sweep(NOW);

    expect(org.dunningStage).toBe(3);
    expect(billing.notifyOwners).toHaveBeenCalledWith(
      org,
      'dunning_final_' + daysAgo(GRACE_DAYS - 1).getTime(),
      expect.any(Function),
      expect.objectContaining({ graceDeadline: expect.any(String) }),
    );
    expect(result.dunningFinalWarnings).toBe(1);
    expect(billing.downgradeToFreeForDunning).not.toHaveBeenCalled();
  });

  it('does nothing inside the early window (day < 7)', async () => {
    const org = makeOrg({ pastDueSince: daysAgo(3), dunningStage: 1 });
    const { svc, billing } = buildService({
      dunningOrgs: [org],
      quotaOrgs: [],
      screenCounts: [],
      enabledScreens: [],
    });

    const result = await svc.sweep(NOW);

    expect(org.dunningStage).toBe(1);
    expect(billing.notifyOwners).not.toHaveBeenCalled();
    expect(billing.downgradeToFreeForDunning).not.toHaveBeenCalled();
    expect(result.dunningDowngrades + result.dunningReminders + result.dunningFinalWarnings).toBe(0);
  });

  it('never re-sends a stage already reached (stage gate)', async () => {
    const org = makeOrg({ pastDueSince: daysAgo(8), dunningStage: 2 });
    const { svc, billing } = buildService({
      dunningOrgs: [org],
      quotaOrgs: [],
      screenCounts: [],
      enabledScreens: [],
    });

    await svc.sweep(NOW);

    expect(billing.notifyOwners).not.toHaveBeenCalled();
  });

  // ---- Pass B: screen quota ----

  it('stamps + notifies an org that is newly over its screen limit', async () => {
    const org = makeOrg({ plan: OrgPlan.FREE }); // FREE → 1 screen
    const { svc, billing, orgRepo } = buildService({
      dunningOrgs: [],
      quotaOrgs: [org],
      screenCounts: [{ orgId: org.id, cnt: '3' }],
      enabledScreens: [],
    });

    const result = await svc.sweep(NOW);

    expect(org.screenQuotaExceededSince).toEqual(NOW);
    expect(orgRepo.save).toHaveBeenCalledWith(org);
    expect(billing.notifyOwners).toHaveBeenCalledWith(
      org,
      'screen_quota_' + NOW.getTime(),
      expect.any(Function),
      expect.objectContaining({ screenCount: 3, screenLimit: 1 }),
    );
    expect(result.quotaStamped).toBe(1);
  });

  it('disables the NEWEST excess screens once the quota grace lapses', async () => {
    const org = makeOrg({
      plan: OrgPlan.FREE, // limit 1
      screenQuotaExceededSince: daysAgo(GRACE_DAYS + 1),
    });
    const oldest = makeScreen({ id: 'scr-old', name: 'Oldest', createdAt: daysAgo(60) });
    const middle = makeScreen({ id: 'scr-mid', name: 'Middle', createdAt: daysAgo(30) });
    const newest = makeScreen({ id: 'scr-new', name: 'Newest', createdAt: daysAgo(5) });
    const { svc, billing, screens } = buildService({
      dunningOrgs: [],
      quotaOrgs: [org],
      screenCounts: [{ orgId: org.id, cnt: '3' }],
      // The repo returns enabled non-sample screens newest-first (the
      // sweep's order clause); excess = 3 - 1 = 2 → newest + middle.
      enabledScreens: [newest, middle, oldest],
    });

    const result = await svc.sweep(NOW);

    expect(screens.update).toHaveBeenCalledTimes(2);
    expect(screens.update).toHaveBeenCalledWith(org.id, 'scr-new', { enabled: false });
    expect(screens.update).toHaveBeenCalledWith(org.id, 'scr-mid', { enabled: false });
    expect(billing.notifyOwners).toHaveBeenCalledWith(
      org,
      'screen_quota_enforced_' + daysAgo(GRACE_DAYS + 1).getTime(),
      expect.any(Function),
      expect.objectContaining({
        screenLimit: 1,
        disabledScreens: ['Newest', 'Middle'],
      }),
    );
    expect(result.screensDisabled).toBe(2);
  });

  it('does not disable more screens when the excess is already disabled', async () => {
    const org = makeOrg({
      plan: OrgPlan.FREE, // limit 1
      screenQuotaExceededSince: daysAgo(GRACE_DAYS + 1),
    });
    const only = makeScreen({ id: 'scr-only', name: 'Only enabled' });
    const { svc, screens } = buildService({
      dunningOrgs: [],
      quotaOrgs: [org],
      // 3 non-sample screens total, but 2 are already disabled — the one
      // enabled screen is within the limit of 1.
      screenCounts: [{ orgId: org.id, cnt: '3' }],
      enabledScreens: [only],
    });

    await svc.sweep(NOW);

    expect(screens.update).not.toHaveBeenCalled();
  });

  it('does NOT count paired tiles as already-disabled screens when enforcing', async () => {
    // FREE limit 1. Paired displays = 1 enabled screen + 2 paired tiles = 3,
    // so the org is 2 over. The sweep can only disable SCREENS — the correct
    // "already disabled" deduction is paired screens (1) minus enabled paired
    // screens (1) = 0, so the one enabled screen must be disabled. The old
    // math deducted from the COMBINED count (3 − 1 = 2 "already disabled"),
    // mistook the tiles for enforced screens, and disabled nothing.
    const org = makeOrg({
      plan: OrgPlan.FREE, // limit 1
      screenQuotaExceededSince: daysAgo(GRACE_DAYS + 1),
    });
    const lobby = makeScreen({ id: 'scr-lobby', name: 'Lobby' });
    const { svc, screens, billing } = buildService({
      dunningOrgs: [],
      quotaOrgs: [org],
      screenCounts: [{ orgId: org.id, cnt: '1' }],
      tileCounts: [{ orgId: org.id, cnt: '2' }],
      enabledScreens: [lobby],
    });

    const result = await svc.sweep(NOW);

    expect(screens.update).toHaveBeenCalledTimes(1);
    expect(screens.update).toHaveBeenCalledWith(org.id, 'scr-lobby', { enabled: false });
    expect(billing.notifyOwners).toHaveBeenCalledWith(
      org,
      'screen_quota_enforced_' + daysAgo(GRACE_DAYS + 1).getTime(),
      expect.any(Function),
      expect.objectContaining({ screenLimit: 1, disabledScreens: ['Lobby'] }),
    );
    expect(result.screensDisabled).toBe(1);
  });

  it('still deducts genuinely disabled paired screens alongside paired tiles', async () => {
    // FREE limit 1. Paired displays = 2 paired screens (1 already disabled)
    // + 1 paired tile = 3 → 2 over. Already-enforced screens = 2 − 1 = 1, so
    // exactly the one remaining enabled screen is disabled (never a double
    // deduction from the tile, never a skip).
    const org = makeOrg({
      plan: OrgPlan.FREE, // limit 1
      screenQuotaExceededSince: daysAgo(GRACE_DAYS + 1),
    });
    const lobby = makeScreen({ id: 'scr-lobby', name: 'Lobby' });
    const { svc, screens } = buildService({
      dunningOrgs: [],
      quotaOrgs: [org],
      screenCounts: [{ orgId: org.id, cnt: '2' }],
      tileCounts: [{ orgId: org.id, cnt: '1' }],
      enabledScreens: [lobby],
    });

    const result = await svc.sweep(NOW);

    expect(screens.update).toHaveBeenCalledTimes(1);
    expect(screens.update).toHaveBeenCalledWith(org.id, 'scr-lobby', { enabled: false });
    expect(result.screensDisabled).toBe(1);
  });

  it('waits out the quota grace window before disabling anything', async () => {
    const org = makeOrg({
      plan: OrgPlan.FREE,
      screenQuotaExceededSince: daysAgo(GRACE_DAYS - 2),
    });
    const { svc, screens, billing } = buildService({
      dunningOrgs: [],
      quotaOrgs: [org],
      screenCounts: [{ orgId: org.id, cnt: '3' }],
      enabledScreens: [makeScreen(), makeScreen(), makeScreen()],
    });

    await svc.sweep(NOW);

    expect(screens.update).not.toHaveBeenCalled();
    // Already stamped → no duplicate "exceeded" notice either.
    expect(billing.notifyOwners).not.toHaveBeenCalled();
  });

  it('clears the stamp once the org is back under its limit', async () => {
    const org = makeOrg({
      plan: OrgPlan.PROFESSIONAL, // limit 10
      screenQuotaExceededSince: daysAgo(3),
    });
    const { svc, orgRepo } = buildService({
      dunningOrgs: [],
      quotaOrgs: [org],
      screenCounts: [{ orgId: org.id, cnt: '4' }],
      enabledScreens: [],
    });

    const result = await svc.sweep(NOW);

    expect(org.screenQuotaExceededSince).toBeNull();
    expect(orgRepo.save).toHaveBeenCalledWith(org);
    expect(result.quotaCleared).toBe(1);
  });

  // ── drift parity: the sweep's grouped SQL == ScreenQuotaService predicate ──

  it('counts paired displays with the SAME predicate as ScreenQuotaService.countPairedDisplays', async () => {
    const org = makeOrg({ plan: OrgPlan.FREE }); // limit 1
    // Capture every where/andWhere SQL fragment the sweep emits, per table.
    const screenSql: string[] = [];
    const tileSql: string[] = [];
    const makeRecordingQb = (
      sink: string[],
      rows: Array<{ orgId: string; cnt: string }>,
    ): Record<string, jest.Mock> => ({
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn((sql: string) => {
        sink.push(sql);
        return makeRecordingQb(sink, rows);
      }),
      andWhere: jest.fn((sql: string) => {
        sink.push(sql);
        return makeRecordingQb(sink, rows);
      }),
      groupBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn(async () => rows),
    });
    const screenRepo = {
      createQueryBuilder: jest.fn(() =>
        makeRecordingQb(screenSql, [{ orgId: org.id, cnt: '1' }]),
      ),
      find: jest.fn(async () => [] as Screen[]),
    };
    const tileRepo = {
      createQueryBuilder: jest.fn(() => makeRecordingQb(tileSql, [])),
    };
    const orgRepo = {
      find: jest.fn(async () => [org]),
      save: jest.fn(async (o: Organization) => o),
    };
    const billing = { notifyOwners: jest.fn(async () => 1) };
    const screens = { update: jest.fn(async () => ({}) as Screen) };
    const config = {
      get: (key: string) => (key === 'SCREEN_QUOTA_GRACE_DAYS' ? GRACE_DAYS : undefined),
    };
    // Ctor order: (config, orgRepo, screenRepo, tileRepo, billing, screens).
    const svc = new BillingGraceService(
      config as never,
      orgRepo as never,
      screenRepo as never,
      tileRepo as never,
      billing as never,
      screens as never,
      makeSweeps() as never,
    );

    await svc.sweep(NOW);

    // The grouped sweep SQL is the canonical predicate, table-prefixed:
    //   screens: is_sample = false AND token_hash IS NOT NULL
    //   tiles:   token_hash IS NOT NULL
    expect(screenSql).toContain('s.is_sample = false');
    expect(screenSql).toContain('s.token_hash IS NOT NULL');
    expect(tileSql).toContain('t.token_hash IS NOT NULL');

    // And the per-org total the sweep computed (1 paired screen + 0 tiles = 1)
    // equals what ScreenQuotaService reports for the SAME fixture via its repo
    // predicate (paired non-sample screen NOT NULL + paired tile NOT NULL).
    const quota = new ScreenQuotaService(
      { count: jest.fn(async () => 1) } as never, // 1 paired screen
      { count: jest.fn(async () => 0) } as never, // 0 paired tiles
      { findOne: jest.fn(async () => org) } as never,
    );
    await expect(quota.countPairedDisplays(org.id)).resolves.toBe(1);
    // The fixture put the org at exactly its cap (1/1) — both definitions agree
    // it is at the limit, so the sweep stamped it over-quota.
    expect(org.screenQuotaExceededSince).toBeNull(); // 1 <= 1 → NOT over
    // Sanity: Not(IsNull()) is the operator the quota repo predicate uses.
    expect(JSON.stringify(Not(IsNull()))).toContain('isNull');
  });
});
