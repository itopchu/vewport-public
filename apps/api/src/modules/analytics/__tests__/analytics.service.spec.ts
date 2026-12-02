import 'reflect-metadata';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Repository, SelectQueryBuilder } from 'typeorm';
import type Redis from 'ioredis';
import { ScreenStatus } from '@vewport/shared-types';
import { AnalyticsService } from '../analytics.service';
import type { ProductAnalyticsService } from '../product-analytics.service';
import type { PlayEventEntity } from '../entities/play-event.entity';
import type { Design } from '../../designs/entities/design.entity';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Screen } from '../../screens/entities/screen.entity';
import type { ScreenHeartbeat } from '../../screens/entities/screen-heartbeat.entity';
import type { PlayEventInputDto } from '../dto/record-events.dto';

/**
 * Minimal fakes for Repository<PlayEventEntity>, Repository<Screen>, and Redis.
 * The service layer never touches TypeORM's internals beyond `insert`,
 * `count`, `findOne`, and a query builder — so we only need to satisfy
 * those call sites.
 */

interface QbCall {
  orgId?: string;
  filter: Record<string, unknown>;
}

function makeQb(rows: PlayEventEntity[], captures: QbCall[]): SelectQueryBuilder<PlayEventEntity> {
  const captured: QbCall = { filter: {} };
  captures.push(captured);
  const qb: Partial<SelectQueryBuilder<PlayEventEntity>> = {
    where(_clause: string, params?: Record<string, unknown>) {
      if (params && 'orgId' in params) captured.orgId = params.orgId as string;
      return qb as SelectQueryBuilder<PlayEventEntity>;
    },
    andWhere(clause: string, params?: Record<string, unknown>) {
      if (params) {
        for (const [key, value] of Object.entries(params)) {
          captured.filter[key] = value;
        }
      }
      captured.filter[clause] = true;
      return qb as SelectQueryBuilder<PlayEventEntity>;
    },
    orderBy() {
      return qb as SelectQueryBuilder<PlayEventEntity>;
    },
    addOrderBy() {
      return qb as SelectQueryBuilder<PlayEventEntity>;
    },
    take() {
      return qb as SelectQueryBuilder<PlayEventEntity>;
    },
    async getMany() {
      return rows;
    },
  };
  return qb as SelectQueryBuilder<PlayEventEntity>;
}

function makePlayEventRepo(
  rowsForQb: PlayEventEntity[] = [],
  captures: QbCall[] = [],
): {
  repo: Repository<PlayEventEntity>;
  inserts: Array<unknown>;
  counts: Array<Record<string, unknown>>;
} {
  const inserts: Array<unknown> = [];
  const counts: Array<Record<string, unknown>> = [];
  let countValue = 0;
  const repo = {
    async insert(rows: unknown) {
      inserts.push(rows);
    },
    async count(args: { where: Record<string, unknown> }) {
      counts.push(args.where);
      countValue += 1;
      // Alternate 10, 7 so totalPlays7d >= playsToday.
      return countValue === 1 ? 10 : 7;
    },
    createQueryBuilder: () => makeQb(rowsForQb, captures),
  } as unknown as Repository<PlayEventEntity>;
  return { repo, inserts, counts };
}

function makeScreenRepo(
  screen: Screen | null,
  counts: { total: number; online: number } = { total: 0, online: 0 },
): Repository<Screen> {
  let n = 0;
  return {
    async findOne() {
      return screen;
    },
    // `proofOfPlay`'s screen-name batch lookup — the analytics-redesign
    // name join. Real behaviour would filter by the requested ids; this
    // fake just returns the single fixture screen (if any) whenever the
    // caller asks for a batch, which is enough for the fixed single-screen
    // fixtures the proofOfPlay tests use.
    async find() {
      return screen ? [screen] : [];
    },
    async count() {
      n += 1;
      return n === 1 ? counts.total : counts.online;
    },
  } as unknown as Repository<Screen>;
}

/**
 * Minimal fake for `Repository<Design>`, used only by `proofOfPlay`'s
 * design-name batch lookup. Returns `designs` filtered has no real
 * filtering — tests pass exactly the fixture(s) they expect matched.
 */
function makeDesignRepo(
  designs: Array<{ id: string; name: string }> = [],
): Repository<Design> {
  return {
    async find() {
      return designs;
    },
  } as unknown as Repository<Design>;
}

function makeRedis(initial: Record<string, string> = {}): {
  redis: Redis;
  store: Record<string, string>;
  dels: string[];
} {
  const store: Record<string, string> = { ...initial };
  const dels: string[] = [];
  const redis = {
    async get(key: string) {
      return store[key] ?? null;
    },
    async set(key: string, value: string) {
      store[key] = value;
      return 'OK';
    },
    async del(key: string) {
      dels.push(key);
      delete store[key];
      return 1;
    },
  } as unknown as Redis;
  return { redis, store, dels };
}

/**
 * Minimal fake for the heartbeat-trail repo. The existing 8 tests run with
 * `ANALYTICS_USE_HEARTBEAT_TRAIL=false` (set in `beforeAll`) so `count` is
 * never hit — we still have to pass *something* typed as
 * `Repository<ScreenHeartbeat>` into the constructor.
 *
 * The 2 heartbeat-trail tests opt back in and use `countValue` to control
 * the return. `calls` is incremented on every `count()` so tests can assert
 * the query path was actually exercised.
 */
interface HeartbeatRepoHandle {
  repo: Repository<ScreenHeartbeat>;
  readonly calls: number;
}

function makeHeartbeatRepo(countValue = 0): HeartbeatRepoHandle {
  const state = { calls: 0 };
  const repo = {
    async count() {
      state.calls += 1;
      return countValue;
    },
  } as unknown as Repository<ScreenHeartbeat>;
  return {
    repo,
    get calls(): number {
      return state.calls;
    },
  };
}

/**
 * Minimal fake for `Repository<Organization>`, used only by the activation-
 * milestone path in `recordEvents`. By default `findOne` returns an org whose
 * `activationMilestoneAt` is already set, so the milestone fast-path short-
 * circuits and the existing roll-up tests stay focused on what they assert.
 * Pass `activationMilestoneAt: null` to exercise the first-play stamp.
 */
function makeOrganizationRepo(
  org: { activationMilestoneAt: Date | null } = { activationMilestoneAt: new Date() },
): {
  repo: Repository<Organization>;
  updates: number;
} {
  const state = { updates: 0 };
  const repo = {
    async findOne() {
      return org as unknown as Organization;
    },
    createQueryBuilder() {
      const qb = {
        update() {
          return qb;
        },
        set() {
          return qb;
        },
        where() {
          return qb;
        },
        andWhere() {
          return qb;
        },
        async execute() {
          state.updates += 1;
          return { affected: 1 };
        },
      };
      return qb as unknown as SelectQueryBuilder<Organization>;
    },
  } as unknown as Repository<Organization>;
  return {
    repo,
    get updates(): number {
      return state.updates;
    },
  };
}

/** No-op {@link ProductAnalyticsService} so `recordEvents` emits nothing in tests. */
function makeProductAnalytics(): {
  service: ProductAnalyticsService;
  captures: Array<{ distinctId: string; event: string }>;
} {
  const captures: Array<{ distinctId: string; event: string }> = [];
  const service = {
    capture(distinctId: string, event: string) {
      captures.push({ distinctId, event });
    },
    groupIdentify() {
      /* no-op */
    },
    async onModuleDestroy() {
      /* no-op */
    },
  } as unknown as ProductAnalyticsService;
  return { service, captures };
}

function screenFixture(overrides: Partial<Screen> = {}): Screen {
  return {
    id: overrides.id ?? '11111111-1111-1111-1111-111111111111',
    organizationId: overrides.organizationId ?? 'org-1',
    name: overrides.name ?? 'Lobby',
    status: overrides.status ?? ScreenStatus.ONLINE,
    lastSeenAt: overrides.lastSeenAt ?? new Date(),
  } as Screen;
}

function rowFixture(overrides: Partial<PlayEventEntity> = {}): PlayEventEntity {
  return {
    id: overrides.id ?? 'pe-1',
    organizationId: overrides.organizationId ?? 'org-1',
    screenId: overrides.screenId ?? 'screen-1',
    designId: overrides.designId ?? 'design-1',
    playlistId: overrides.playlistId ?? null,
    playlistItemId: overrides.playlistItemId ?? null,
    startedAt: overrides.startedAt ?? new Date('2026-04-23T09:00:00Z'),
    durationSeconds: overrides.durationSeconds ?? 12,
    endedReason: overrides.endedReason ?? 'completed',
    createdAt: overrides.createdAt ?? new Date(),
  } as PlayEventEntity;
}

describe('AnalyticsService', () => {
  let previousFlag: string | undefined;
  beforeAll(() => {
    previousFlag = process.env.ANALYTICS_USE_HEARTBEAT_TRAIL;
    // Keep the pre-6.2 legacy uptime path for this block so existing
    // assertions (which derive uptime from last_seen_at) still hold.
    process.env.ANALYTICS_USE_HEARTBEAT_TRAIL = 'false';
  });
  afterAll(() => {
    if (previousFlag === undefined) {
      delete process.env.ANALYTICS_USE_HEARTBEAT_TRAIL;
    } else {
      process.env.ANALYTICS_USE_HEARTBEAT_TRAIL = previousFlag;
    }
  });

  it('recordEvents bulk inserts with correct orgId/screenId', async () => {
    const { repo, inserts } = makePlayEventRepo();
    const screenRepo = makeScreenRepo(screenFixture());
    const { redis } = makeRedis();
    const service = new AnalyticsService(repo, screenRepo, makeHeartbeatRepo().repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);

    const events: PlayEventInputDto[] = [
      {
        screenId: 'screen-1',
        designId: 'd-1',
        playlistId: null,
        playlistItemId: null,
        startedAt: '2026-04-23T09:00:00.000Z',
        durationSeconds: 10,
        endedReason: 'completed',
      },
      {
        screenId: 'screen-1',
        designId: 'd-2',
        playlistId: null,
        playlistItemId: null,
        startedAt: '2026-04-23T09:00:10.000Z',
        durationSeconds: 15,
        endedReason: 'replaced',
      },
    ];

    const ack = await service.recordEvents('org-1', 'screen-1', events);
    expect(ack.accepted).toBe(2);
    expect(inserts).toHaveLength(1);
    const rows = inserts[0] as Array<{ organizationId: string; screenId: string }>;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.organizationId).toBe('org-1');
      expect(row.screenId).toBe('screen-1');
    }
  });

  it("recordEvents rejects when event screenId doesn't match the token's screen", async () => {
    const { repo, inserts } = makePlayEventRepo();
    const screenRepo = makeScreenRepo(screenFixture());
    const { redis } = makeRedis();
    const service = new AnalyticsService(repo, screenRepo, makeHeartbeatRepo().repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);

    const events: PlayEventInputDto[] = [
      {
        screenId: 'other-screen',
        designId: null,
        playlistId: null,
        playlistItemId: null,
        startedAt: '2026-04-23T09:00:00.000Z',
        durationSeconds: 5,
        endedReason: 'completed',
      },
    ];

    await expect(service.recordEvents('org-1', 'screen-1', events)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(inserts).toHaveLength(0);
  });

  it('dashboardStats returns correct counts from mocked repos', async () => {
    const { repo } = makePlayEventRepo();
    const screenRepo = makeScreenRepo(null, { total: 4, online: 3 });
    const { redis, store } = makeRedis();
    const service = new AnalyticsService(repo, screenRepo, makeHeartbeatRepo().repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);

    const stats = await service.dashboardStats('org-1');
    expect(stats.totalScreens).toBe(4);
    expect(stats.onlineScreens).toBe(3);
    expect(stats.onlinePercent).toBe(75);
    expect(typeof stats.playsToday).toBe('number');
    expect(typeof stats.totalPlays7d).toBe('number');
    // Cache populated as a side-effect.
    expect(store['analytics:dashboard:org-1']).toBeDefined();
  });

  it('dashboardStats uses Redis cache on second call', async () => {
    const { repo } = makePlayEventRepo();
    const screenRepo = makeScreenRepo(null, { total: 100, online: 99 });
    const cached = JSON.stringify({
      totalScreens: 2,
      onlineScreens: 1,
      onlinePercent: 50,
      playsToday: 7,
      totalPlays7d: 30,
      avgUptimePercent7d: 90,
    });
    const { redis } = makeRedis({ 'analytics:dashboard:org-1': cached });
    const service = new AnalyticsService(repo, screenRepo, makeHeartbeatRepo().repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);

    const stats = await service.dashboardStats('org-1');
    // Should be the cached numbers, not the mock's 100/99.
    expect(stats.totalScreens).toBe(2);
    expect(stats.onlineScreens).toBe(1);
    expect(stats.playsToday).toBe(7);
    expect(stats.totalPlays7d).toBe(30);
  });

  it('screenUptime computes from last_seen_at correctly', async () => {
    const { repo } = makePlayEventRepo();
    const freshSeen = new Date(Date.now() - 30 * 1000); // 30s ago → up
    const screen = screenFixture({
      id: 's-1',
      lastSeenAt: freshSeen,
      status: ScreenStatus.ONLINE,
    });
    const screenRepo = makeScreenRepo(screen);
    const { redis } = makeRedis();
    const service = new AnalyticsService(repo, screenRepo, makeHeartbeatRepo().repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);

    const summary = await service.screenUptime('org-1', 's-1', '24h');
    expect(summary.screenId).toBe('s-1');
    expect(summary.uptimePercentLast24h).toBe(100);
    expect(summary.uptimeSecondsLast24h).toBe(24 * 60 * 60);
    expect(summary.lastOfflineAt).toBeNull();

    // Offline screen: lastSeenAt far in the past.
    const staleSeen = new Date(Date.now() - 12 * 60 * 60 * 1000); // 12h ago
    const screen2 = screenFixture({
      id: 's-2',
      lastSeenAt: staleSeen,
      status: ScreenStatus.OFFLINE,
    });
    const screenRepo2 = makeScreenRepo(screen2);
    const service2 = new AnalyticsService(repo, screenRepo2, makeHeartbeatRepo().repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);
    const summary2 = await service2.screenUptime('org-1', 's-2', '24h');
    expect(summary2.uptimePercentLast24h).toBeLessThan(100);
    expect(summary2.uptimePercentLast24h).toBeGreaterThanOrEqual(45);
    expect(summary2.lastOfflineAt).toBe(staleSeen.toISOString());

    // Missing screen → NotFound.
    const screenRepo3 = makeScreenRepo(null);
    const service3 = new AnalyticsService(repo, screenRepo3, makeHeartbeatRepo().repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);
    await expect(service3.screenUptime('org-1', 'missing', '24h')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('proofOfPlay filters by date range', async () => {
    const rows = [rowFixture({ id: 'a' }), rowFixture({ id: 'b' })];
    const captures: QbCall[] = [];
    const { repo } = makePlayEventRepo(rows, captures);
    const screenRepo = makeScreenRepo(null);
    const { redis } = makeRedis();
    const service = new AnalyticsService(repo, screenRepo, makeHeartbeatRepo().repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);

    const page = await service.proofOfPlay(
      'org-1',
      { from: '2026-04-22T00:00:00.000Z', to: '2026-04-24T00:00:00.000Z' },
      undefined,
      50,
    );
    expect(page.items).toHaveLength(2);
    expect(captures[0].orgId).toBe('org-1');
    expect(captures[0].filter.from).toBe('2026-04-22T00:00:00.000Z');
    expect(captures[0].filter.to).toBe('2026-04-24T00:00:00.000Z');
  });

  it('proofOfPlay filters by designId', async () => {
    const rows = [rowFixture({ id: 'a', designId: 'd-X' })];
    const captures: QbCall[] = [];
    const { repo } = makePlayEventRepo(rows, captures);
    const screenRepo = makeScreenRepo(null);
    const { redis } = makeRedis();
    const service = new AnalyticsService(repo, screenRepo, makeHeartbeatRepo().repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);

    await service.proofOfPlay('org-1', { designId: 'd-X' }, undefined, 50);
    expect(captures[0].filter.designId).toBe('d-X');
  });

  it('proofOfPlay enriches rows with org-scoped screen and design names', async () => {
    const rows = [rowFixture({ id: 'a', screenId: 'screen-1', designId: 'design-1' })];
    const { repo } = makePlayEventRepo(rows, []);
    const screenRepo = makeScreenRepo(screenFixture({ id: 'screen-1', name: 'Lobby' }));
    const designRepo = makeDesignRepo([{ id: 'design-1', name: 'Welcome Board' }]);
    const { redis } = makeRedis();
    const service = new AnalyticsService(
      repo,
      screenRepo,
      makeHeartbeatRepo().repo,
      makeOrganizationRepo().repo,
      redis,
      makeProductAnalytics().service,
      undefined,
      designRepo,
    );

    const page = await service.proofOfPlay('org-1', {}, undefined, 50);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.screenName).toBe('Lobby');
    expect(page.items[0]?.designName).toBe('Welcome Board');
  });

  it('proofOfPlay falls back to null names for a deleted screen/design', async () => {
    const rows = [
      rowFixture({ id: 'a', screenId: 'screen-gone', designId: 'design-gone' }),
    ];
    const { repo } = makePlayEventRepo(rows, []);
    const screenRepo = makeScreenRepo(null);
    const designRepo = makeDesignRepo([]);
    const { redis } = makeRedis();
    const service = new AnalyticsService(
      repo,
      screenRepo,
      makeHeartbeatRepo().repo,
      makeOrganizationRepo().repo,
      redis,
      makeProductAnalytics().service,
      undefined,
      designRepo,
    );

    const page = await service.proofOfPlay('org-1', {}, undefined, 50);
    expect(page.items[0]?.screenName).toBeNull();
    expect(page.items[0]?.designName).toBeNull();
  });

  it('proofOfPlay resolves designName to null when designId is null, without a lookup', async () => {
    // rowFixture's `designId` default falls back to 'design-1' via `??`,
    // which can't be overridden to null through the overrides object — set
    // it directly on the fixture instead.
    const rows = [{ ...rowFixture({ id: 'a' }), designId: null }];
    const { repo } = makePlayEventRepo(rows, []);
    const screenRepo = makeScreenRepo(null);
    const { redis } = makeRedis();
    // No designRepo passed (undefined, cut-down rig) — must not throw and
    // must resolve every designName to null rather than attempting a lookup.
    const service = new AnalyticsService(
      repo,
      screenRepo,
      makeHeartbeatRepo().repo,
      makeOrganizationRepo().repo,
      redis,
      makeProductAnalytics().service,
    );

    const page = await service.proofOfPlay('org-1', {}, undefined, 50);
    expect(page.items[0]?.designName).toBeNull();
    expect(page.items[0]?.designId).toBeNull();
  });

  it('proofOfPlayCsvStream emits header and rows', async () => {
    const rows = [
      rowFixture({
        id: 'row-1',
        organizationId: 'org-1',
        screenId: 'screen-1',
        designId: 'design-1',
        startedAt: new Date('2026-04-23T09:00:00Z'),
        durationSeconds: 30,
        endedReason: 'completed',
      }),
    ];
    let batchNum = 0;
    const repo = {
      createQueryBuilder() {
        const captured: QbCall = { filter: {} };
        const qb: Partial<SelectQueryBuilder<PlayEventEntity>> = {
          where() {
            return qb as SelectQueryBuilder<PlayEventEntity>;
          },
          andWhere() {
            return qb as SelectQueryBuilder<PlayEventEntity>;
          },
          orderBy() {
            return qb as SelectQueryBuilder<PlayEventEntity>;
          },
          addOrderBy() {
            return qb as SelectQueryBuilder<PlayEventEntity>;
          },
          take() {
            return qb as SelectQueryBuilder<PlayEventEntity>;
          },
          async getMany() {
            batchNum += 1;
            return batchNum === 1 ? rows : [];
          },
        };
        void captured;
        return qb as SelectQueryBuilder<PlayEventEntity>;
      },
    } as unknown as Repository<PlayEventEntity>;

    const screenRepo = makeScreenRepo(null);
    const { redis } = makeRedis();
    const service = new AnalyticsService(repo, screenRepo, makeHeartbeatRepo().repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);

    const stream = service.proofOfPlayCsvStream('org-1', {});
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
    }
    const csv = Buffer.concat(chunks).toString('utf8');
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe(
      'id,organization_id,screen_id,design_id,playlist_id,playlist_item_id,started_at,duration_seconds,ended_reason',
    );
    expect(lines[1]).toContain('row-1');
    expect(lines[1]).toContain('design-1');
    expect(lines[1]).toContain('completed');
    expect(lines[1]).toContain('2026-04-23T09:00:00.000Z');
  });
});

describe('AnalyticsService — heartbeat-trail uptime', () => {
  let previousFlag: string | undefined;
  beforeAll(() => {
    previousFlag = process.env.ANALYTICS_USE_HEARTBEAT_TRAIL;
    process.env.ANALYTICS_USE_HEARTBEAT_TRAIL = 'true';
  });
  afterAll(() => {
    if (previousFlag === undefined) {
      delete process.env.ANALYTICS_USE_HEARTBEAT_TRAIL;
    } else {
      process.env.ANALYTICS_USE_HEARTBEAT_TRAIL = previousFlag;
    }
  });

  // screenUptime is called with window='24h' but the service computes both
  // 24h and 7d fractions. We only care about the 24h assertion in both
  // cases; the 7d number is a side-effect that's fine either way.
  //
  // Phase 3.3: the gateway only INSERTs a trail row every
  // HEARTBEAT_TRAIL_SAMPLING_FACTOR (4) beats, so the expected-row divisor is
  // window / (cadence × 4). With the default 30s cadence the expected TRAIL
  // rows in 24h = floor(86400 / 120) = 720 (was 2880 pre-sampling). We use a
  // screen with lastSeenAt recent enough to suppress the legacy fallback
  // path for when count throws (it doesn't throw here).
  it('uptime is 100% when count equals the sampled expected rows (window / (cadence × N))', async () => {
    // 24h expected = floor(86400 / (30 × 4)) = 720; with count=720 both
    // windows saturate the min(1, actual/expected) clamp at 1.0 → 100%.
    const { repo } = makePlayEventRepo();
    const screen = screenFixture({
      id: 's-trail-full',
      lastSeenAt: new Date(),
      status: ScreenStatus.ONLINE,
    });
    const screenRepo = makeScreenRepo(screen);
    const heartbeats = makeHeartbeatRepo(720);
    const { redis } = makeRedis();
    const service = new AnalyticsService(repo, screenRepo, heartbeats.repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);

    const summary = await service.screenUptime('org-1', 's-trail-full', '24h');
    expect(summary.uptimePercentLast24h).toBe(100);
    expect(summary.uptimeSecondsLast24h).toBe(24 * 60 * 60);
    // The fraction helper was called once per window (24h + 7d).
    expect(heartbeats.calls).toBeGreaterThanOrEqual(2);
  });

  it('uptime is 50% when half the expected sampled rows are missing', async () => {
    // 24h expected = floor(86400 / (30 × 4)) = 720; count=360 →
    // fraction=0.5 → 50% for the 24h window. The 7d window sees
    // expected=floor(604800 / 120)=5040 and actual=360 → fraction≈0.0714 →
    // ~7%, which we assert separately.
    const { repo } = makePlayEventRepo();
    const screen = screenFixture({
      id: 's-trail-half',
      lastSeenAt: new Date(),
      status: ScreenStatus.ONLINE,
    });
    const screenRepo = makeScreenRepo(screen);
    const heartbeats = makeHeartbeatRepo(360);
    const { redis } = makeRedis();
    const service = new AnalyticsService(repo, screenRepo, heartbeats.repo, makeOrganizationRepo().repo, redis, makeProductAnalytics().service);

    const summary = await service.screenUptime('org-1', 's-trail-half', '24h');
    expect(summary.uptimePercentLast24h).toBe(50);
    expect(summary.uptimeSecondsLast24h).toBe(Math.floor(24 * 60 * 60 * 0.5));
    // 7d fraction on the same actual → ~7%.
    expect(summary.uptimePercentLast7d).toBeLessThan(10);
    expect(heartbeats.calls).toBeGreaterThanOrEqual(2);
  });

  it('threads a NON-default cadence from config into the divisor (cadence × N, never re-hardcoded)', async () => {
    // Cadence 60s (the hard cap) × factor 4 = 240s row spacing. 24h expected
    // = floor(86400 / 240) = 360; count=180 → exactly 50%. Under the old
    // hardcoded 30s divisor this same count would read as 180/720 = 25%,
    // so the assertion fails unless the config value actually reaches the
    // divisor.
    const { repo } = makePlayEventRepo();
    const screen = screenFixture({
      id: 's-trail-cadence',
      lastSeenAt: new Date(),
      status: ScreenStatus.ONLINE,
    });
    const screenRepo = makeScreenRepo(screen);
    const heartbeats = makeHeartbeatRepo(180);
    const { redis } = makeRedis();
    const config = {
      get: (key: string): unknown =>
        key === 'PLAYER_HEARTBEAT_INTERVAL_SECONDS' ? 60 : undefined,
    } as unknown as import('@nestjs/config').ConfigService<
      Record<string, unknown>,
      true
    >;
    const service = new AnalyticsService(
      repo,
      screenRepo,
      heartbeats.repo,
      makeOrganizationRepo().repo,
      redis,
      makeProductAnalytics().service,
      config as never,
    );

    const summary = await service.screenUptime('org-1', 's-trail-cadence', '24h');
    expect(summary.uptimePercentLast24h).toBe(50);
    expect(summary.uptimeSecondsLast24h).toBe(Math.floor(24 * 60 * 60 * 0.5));
  });
});
