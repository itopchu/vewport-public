import { Readable } from 'node:stream';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type Redis from 'ioredis';
import { Between, In, LessThan, MoreThanOrEqual, Not, Repository } from 'typeorm';
import {
  ScreenStatus,
  type DashboardStats,
  type PlayEventEndedReason,
  type ProofOfPlayFilter,
  type ScreenActivity,
  type ScreenActivityGranularity,
  type ScreenUptimeSummary,
} from '@vewport/shared-types';
import {
  HEARTBEAT_TRAIL_SAMPLING_FACTOR,
  type EnvConfig,
} from '../../config/app.config';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import { Design } from '../designs/entities/design.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { Screen } from '../screens/entities/screen.entity';
import { ScreenHeartbeat } from '../screens/entities/screen-heartbeat.entity';
import { PlayEventEntity } from './entities/play-event.entity';
import { ProductAnalyticsService } from './product-analytics.service';
import type { PlayEventInputDto } from './dto/record-events.dto';
import type { UptimeWindow } from './dto/uptime-query.dto';

export interface ProofOfPlayPage {
  items: PlayEventRow[];
  nextCursor: string | null;
}

export interface PlayEventRow {
  id: string;
  organizationId: string;
  screenId: string;
  designId: string | null;
  playlistId: string | null;
  playlistItemId: string | null;
  startedAt: string;
  durationSeconds: number;
  endedReason: PlayEventEndedReason;
  /** Org-scoped name join (Analytics redesign) — null when the screen was deleted. */
  screenName: string | null;
  /** Org-scoped name join — null when `designId` is null or the design was deleted. */
  designName: string | null;
}

interface ProofOfPlayCursor {
  startedAt: string;
  id: string;
}

/**
 * Short-lived cache TTL for the dashboard roll-up (seconds). A busy
 * control-room dashboard refreshes the whole stat block on focus so we
 * deduplicate hits for a 30-second window.
 */
const DASHBOARD_CACHE_TTL_SECONDS = 30;

/**
 * Window, in seconds, that a `screens.last_seen_at` value is treated as
 * "currently up". Heartbeats arrive every 30s so 120s tolerates two skipped
 * intervals before marking the screen offline. Used by the legacy uptime
 * approximation and the dashboard "online-right-now" tile.
 */
const SCREEN_UPTIME_FRESHNESS_SECONDS = 120;

/**
 * Fallback heartbeat cadence (seconds) when no ConfigService is wired (cut-
 * down test rigs only — real boots always resolve the schema default). The
 * live value comes from `PLAYER_HEARTBEAT_INTERVAL_SECONDS`; the expected
 * spacing between TRAIL rows is cadence × HEARTBEAT_TRAIL_SAMPLING_FACTOR,
 * because the ScreensGateway only INSERTs every Nth beat (Phase 3.3). The
 * count of trail rows in a window divided by (window / that spacing) is the
 * fraction of expected rows that actually arrived, i.e. uptime.
 */
const DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 30;

const DEFAULT_PROOF_OF_PLAY_PAGE_SIZE = 50;

/**
 * When `true`, uptime is computed from the `screen_heartbeats` trail
 * (supersedes Decision #85). When `false`, the legacy last_seen_at
 * approximation is used — kept as a rollback path behind
 * `ANALYTICS_USE_HEARTBEAT_TRAIL=false`.
 */
function readHeartbeatTrailFlag(): boolean {
  const raw = process.env.ANALYTICS_USE_HEARTBEAT_TRAIL;
  if (raw === undefined) return true;
  return raw.toLowerCase() !== 'false' && raw !== '0';
}

@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);
  private readonly useHeartbeatTrail: boolean = readHeartbeatTrailFlag();
  /**
   * Expected seconds between `screen_heartbeats` TRAIL rows: the configured
   * heartbeat cadence × the gateway's sampling factor (Phase 3.3 — the
   * gateway only inserts every Nth beat). This is the uptime divisor's unit;
   * it MUST mirror the write side (ScreensGateway) or uptime silently drifts.
   */
  private readonly trailExpectedSpacingSeconds: number;

  constructor(
    @InjectRepository(PlayEventEntity)
    private readonly playEventRepo: Repository<PlayEventEntity>,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(ScreenHeartbeat)
    private readonly heartbeatRepo: Repository<ScreenHeartbeat>,
    @InjectRepository(Organization)
    private readonly organizationRepo: Repository<Organization>,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly productAnalytics: ProductAnalyticsService,
    /**
     * `@Optional()` ONLY for unit-test rigs that construct the service
     * positionally — ConfigModule is global, so this always resolves in a
     * real app. When absent, the 30s default cadence applies.
     */
    @Optional()
    private readonly config: ConfigService<EnvConfig, true> | undefined = undefined,
    /**
     * `@Optional()` ONLY for unit-test rigs that construct the service
     * positionally (same reasoning as `config` above) — `AnalyticsModule`
     * always provides it in a real app. Used solely for the org-scoped
     * design-name join in `proofOfPlay`; `undefined` degrades to
     * `designName: null` on every row rather than throwing. Placed LAST
     * (after `config`) so existing positional test constructions that pass
     * `config` as the 7th argument are unaffected.
     */
    @Optional()
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design> | undefined = undefined,
  ) {
    // Guarded beyond `??`: cut-down rigs stub `config.get` loosely; a
    // non-number must never enter the uptime divisor. Real boots always
    // resolve the schema-validated integer.
    const rawCadence: unknown = this.config?.get(
      'PLAYER_HEARTBEAT_INTERVAL_SECONDS',
      { infer: true },
    );
    const cadenceSeconds =
      typeof rawCadence === 'number' &&
      Number.isFinite(rawCadence) &&
      rawCadence > 0
        ? rawCadence
        : DEFAULT_HEARTBEAT_INTERVAL_SECONDS;
    this.trailExpectedSpacingSeconds =
      cadenceSeconds * HEARTBEAT_TRAIL_SAMPLING_FACTOR;
  }

  // ------------------------------------------------------------------
  // Event ingest
  // ------------------------------------------------------------------

  /**
   * Bulk-insert events emitted by a player. Every event in the batch must
   * carry the same `screenId` as the token-bound screen — the caller passes
   * `tokenScreenId` from the `ScreenTokenGuard` so this layer can reject a
   * compromised player trying to fabricate rows for a sibling screen.
   */
  async recordEvents(
    orgId: string,
    tokenScreenId: string,
    events: PlayEventInputDto[],
  ): Promise<{ accepted: number }> {
    if (events.length === 0) return { accepted: 0 };

    for (const event of events) {
      if (event.screenId !== tokenScreenId) {
        this.logger.warn(
          'Rejecting batch from screen ' +
            tokenScreenId +
            ' — event.screenId=' +
            event.screenId +
            ' does not match token-bound screen',
        );
        throw new ForbiddenException(
          'events.screenId must match the authenticated screen',
        );
      }
    }

    const rows = events.map((e) => ({
      organizationId: orgId,
      screenId: e.screenId,
      designId: e.designId ?? null,
      playlistId: e.playlistId ?? null,
      playlistItemId: e.playlistItemId ?? null,
      startedAt: new Date(e.startedAt),
      durationSeconds: Math.max(0, Math.floor(e.durationSeconds)),
      endedReason: e.endedReason,
    }));

    try {
      await this.playEventRepo.insert(rows);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to insert ' + String(rows.length) + ' play events for screen ' +
          tokenScreenId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to record play events');
    }

    this.logger.log(
      'Recorded ' + String(rows.length) + ' play events for screen ' + tokenScreenId,
    );

    // Dashboard cache becomes stale the moment a new event lands.
    try {
      await this.redis.del(this.dashboardCacheKey(orgId));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('Failed to invalidate dashboard cache: ' + err.message);
    }

    // Activation milestone — the org's first real play on a non-sample screen.
    // Best-effort and never throws: a telemetry/stamp hiccup must not fail the
    // player ingest that produced the play.
    await this.maybeStampActivationMilestone(orgId, tokenScreenId);

    return { accepted: rows.length };
  }

  /**
   * Stamp `organizations.activation_milestone_at` exactly once — the first
   * time an org records a real play on a NON-sample screen — and emit a
   * `screen_first_play` product event alongside it.
   *
   * `activation_milestone_at` is the single source of truth other features
   * (referral-reward qualification, the admin Growth funnel) read; this method
   * OWNS writing it. The stamp is concurrency-safe: a conditional
   * `UPDATE ... WHERE activation_milestone_at IS NULL` lets the database settle
   * a race between two simultaneous first-play batches, and only the writer
   * whose UPDATE actually affected a row emits the event — so the milestone
   * fires once even under concurrent ingest.
   *
   * Sample screens (`is_sample = true`, seeded by onboarding) are excluded: a
   * tour playlist playing must not "activate" the workspace. Entirely
   * best-effort — every failure is logged and swallowed.
   */
  private async maybeStampActivationMilestone(
    orgId: string,
    screenId: string,
  ): Promise<void> {
    try {
      // Cheap guard: the token-bound screen must exist, belong to the org, and
      // not be a sample screen. All events in the batch share `screenId`, so a
      // single lookup decides the whole batch.
      const screen = await this.screenRepo.findOne({
        where: { id: screenId, organizationId: orgId },
        select: ['id', 'isSample'],
      });
      if (!screen || screen.isSample) {
        return;
      }

      // Fast path: skip the write entirely once the milestone is already set,
      // so the conditional UPDATE only runs on the (rare) first-play batch.
      const org = await this.organizationRepo.findOne({
        where: { id: orgId },
        select: ['id', 'activationMilestoneAt'],
      });
      if (!org || org.activationMilestoneAt !== null) {
        return;
      }

      const now = new Date();
      const result = await this.organizationRepo
        .createQueryBuilder()
        .update(Organization)
        .set({ activationMilestoneAt: now })
        .where('id = :orgId', { orgId })
        .andWhere('activation_milestone_at IS NULL')
        .execute();

      // Only the writer that actually flipped the row owns the milestone — this
      // is what makes the event fire exactly once under concurrent ingest.
      if ((result.affected ?? 0) === 0) {
        return;
      }

      this.logger.log(
        'Activation milestone reached for org ' +
          orgId +
          ' — first real play on screen ' +
          screenId,
      );

      this.productAnalytics.capture(orgId, 'screen_first_play', {
        screenId,
        milestoneAt: now.toISOString(),
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to evaluate/stamp activation milestone for org ' +
          orgId +
          ': ' +
          err.message,
      );
    }
  }

  // ------------------------------------------------------------------
  // Dashboard
  // ------------------------------------------------------------------

  async dashboardStats(orgId: string): Promise<DashboardStats> {
    const cacheKey = this.dashboardCacheKey(orgId);

    try {
      const cached = await this.redis.get(cacheKey);
      if (cached !== null) {
        const parsed = safeParseJson(cached);
        if (parsed !== null && isDashboardStats(parsed)) {
          return parsed;
        }
        this.logger.warn(
          'Dropping malformed dashboard cache payload for org ' + orgId,
        );
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('Redis GET failed (continuing): ' + err.message);
    }

    const freshnessCutoff = new Date(
      Date.now() - SCREEN_UPTIME_FRESHNESS_SECONDS * 1000,
    );

    const [totalScreens, onlineScreens] = await Promise.all([
      this.screenRepo.count({ where: { organizationId: orgId } }),
      this.screenRepo.count({
        where: {
          organizationId: orgId,
          status: ScreenStatus.ONLINE,
          lastSeenAt: MoreThanOrEqual(freshnessCutoff),
        },
      }),
    ]);

    const startOfTodayUtc = startOfUtcDay(new Date());
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const [playsToday, totalPlays7d] = await Promise.all([
      this.playEventRepo.count({
        where: {
          organizationId: orgId,
          startedAt: MoreThanOrEqual(startOfTodayUtc),
        },
      }),
      this.playEventRepo.count({
        where: {
          organizationId: orgId,
          startedAt: MoreThanOrEqual(sevenDaysAgo),
        },
      }),
    ]);

    const onlinePercent =
      totalScreens === 0 ? 0 : Math.round((onlineScreens / totalScreens) * 100);
    const avgUptimePercent7d = await this.computeAvgUptimePercent7d(
      orgId,
      totalScreens,
      onlinePercent,
    );

    const stats: DashboardStats = {
      totalScreens,
      onlineScreens,
      onlinePercent,
      playsToday,
      totalPlays7d,
      avgUptimePercent7d,
    };

    try {
      await this.redis.set(
        cacheKey,
        JSON.stringify(stats),
        'EX',
        DASHBOARD_CACHE_TTL_SECONDS,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('Redis SET failed (continuing): ' + err.message);
    }

    return stats;
  }

  // ------------------------------------------------------------------
  // Uptime
  // ------------------------------------------------------------------

  /**
   * Per-screen uptime over a 24h or 7d window.
   *
   * Heartbeat-trail mode (Session 6.2 default):
   *   uptimeFraction = actualTrailRows / expectedTrailRows, clamped to 1.
   *   Expected = floor(window / (cadence × HEARTBEAT_TRAIL_SAMPLING_FACTOR))
   *   — the gateway samples the trail INSERT every Nth beat (Phase 3.3), so
   *   the divisor uses the row spacing, not the raw beat cadence. All rows
   *   received yields uptime = 1; none yields 0.
   *
   * Legacy mode (ANALYTICS_USE_HEARTBEAT_TRAIL=false, kept as a rollback
   * path): uptime is derived entirely from `screens.last_seen_at`, same as
   * pre-6.2. Returned `uptimeSeconds*` fields use the same fraction × window
   * formula so the UI code that renders `uptimePercentLast24h` doesn't care
   * which path produced the number.
   */
  async screenUptime(
    orgId: string,
    screenId: string,
    window: UptimeWindow,
  ): Promise<ScreenUptimeSummary> {
    const screen = await this.screenRepo.findOne({
      where: { id: screenId, organizationId: orgId },
    });
    if (!screen) {
      throw new NotFoundException('Screen ' + screenId + ' not found');
    }

    const windowSeconds24h = 24 * 60 * 60;
    const windowSeconds7d = 7 * 24 * 60 * 60;

    const fraction24h = await this.uptimeFraction(screen.id, windowSeconds24h);
    const fraction7d = await this.uptimeFraction(screen.id, windowSeconds7d);

    const uptimeSecondsLast24h = Math.floor(windowSeconds24h * fraction24h);
    const uptimeSecondsLast7d = Math.floor(windowSeconds7d * fraction7d);
    const uptimePercentLast24h = Math.round(fraction24h * 100);
    const uptimePercentLast7d = Math.round(fraction7d * 100);

    const summary: ScreenUptimeSummary = {
      screenId: screen.id,
      uptimeSecondsLast24h,
      uptimeSecondsLast7d,
      lastOfflineAt:
        screen.status === ScreenStatus.OFFLINE ||
        screen.status === ScreenStatus.ERROR
          ? screen.lastSeenAt
            ? screen.lastSeenAt.toISOString()
            : null
          : null,
      uptimePercentLast24h,
      uptimePercentLast7d,
    };

    // `window` selects which field takes centre-stage in the UI; both fields
    // are returned regardless for callers that want to render both numbers.
    void window;
    return summary;
  }

  /**
   * Per-screen activity timeline. Buckets the heartbeat trail at the
   * requested granularity (recent2h = 8×15-min, hour = 24×1h, day =
   * 30×1d, week = 12×1w) and marks each bucket online (>=1 heartbeat)
   * or offline. One grouped SQL query; the full contiguous series is
   * built in JS so empty buckets render as offline gaps.
   *
   * Tenant-scoped: the screen must belong to `orgId` (404 otherwise);
   * the heartbeat query is then keyed by the verified screen id.
   */
  async screenActivity(
    orgId: string,
    screenId: string,
    granularity: ScreenActivityGranularity,
  ): Promise<ScreenActivity> {
    const screen = await this.screenRepo.findOne({
      where: { id: screenId, organizationId: orgId },
    });
    if (!screen) {
      throw new NotFoundException('Screen ' + screenId + ' not found');
    }

    const RECENT2H_STEP_MS = 15 * 60 * 1000;
    const cfg = {
      // 8 fifteen-minute buckets = the last 2 hours, a fine "right now" view.
      recent2h: { count: 8, stepMs: RECENT2H_STEP_MS },
      hour: { count: 24, stepMs: 60 * 60 * 1000 },
      day: { count: 30, stepMs: 24 * 60 * 60 * 1000 },
      week: { count: 12, stepMs: 7 * 24 * 60 * 60 * 1000 },
    }[granularity];

    // Truncate `now` to the bucket boundary (UTC) so the JS series aligns
    // exactly with the SQL bucket key, then walk back `count`.
    const truncate = (d: Date): Date => {
      const u = new Date(d.getTime());
      u.setUTCMilliseconds(0);
      u.setUTCSeconds(0);
      if (granularity === 'recent2h') {
        // Floor to the 15-minute boundary; the SQL mirror floors epoch/900.
        u.setUTCMinutes(Math.floor(u.getUTCMinutes() / 15) * 15);
        return u;
      }
      u.setUTCMinutes(0);
      if (granularity === 'hour') return u;
      u.setUTCHours(0);
      if (granularity === 'day') return u;
      // Postgres date_trunc('week') => Monday 00:00 UTC.
      const dow = u.getUTCDay();
      u.setUTCDate(u.getUTCDate() - ((dow + 6) % 7));
      return u;
    };

    const currentBucket = truncate(new Date());
    const windowStart = new Date(
      currentBucket.getTime() - (cfg.count - 1) * cfg.stepMs,
    );

    let rows: Array<{ bucket_epoch: string; n: number }> = [];
    try {
      if (granularity === 'recent2h') {
        // Postgres `date_trunc` has no 15-minute unit, so floor the epoch to a
        // 15-minute (900s) grid arithmetically. The JS `truncate` above floors
        // to the same grid, so the bucket keys line up exactly.
        rows = (await this.heartbeatRepo.query(
          `SELECT (floor(extract(epoch from received_at) / 900) * 900)::bigint AS bucket_epoch,
                  count(*)::int AS n
             FROM screen_heartbeats
            WHERE screen_id = $1 AND received_at >= $2
            GROUP BY 1`,
          [screenId, windowStart.toISOString()],
        )) as Array<{ bucket_epoch: string; n: number }>;
      } else {
        rows = (await this.heartbeatRepo.query(
          `SELECT extract(epoch from date_trunc($1::text, received_at))::bigint AS bucket_epoch,
                  count(*)::int AS n
             FROM screen_heartbeats
            WHERE screen_id = $2 AND received_at >= $3
            GROUP BY 1`,
          [granularity, screenId, windowStart.toISOString()],
        )) as Array<{ bucket_epoch: string; n: number }>;
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'screenActivity heartbeat aggregation failed for ' +
          screenId +
          ': ' +
          err.message,
      );
      rows = [];
    }

    const counts = new Map<number, number>();
    for (const r of rows) {
      counts.set(Number(r.bucket_epoch) * 1000, Number(r.n));
    }

    const buckets = Array.from({ length: cfg.count }, (_v, i) => {
      const startMs = windowStart.getTime() + i * cfg.stepMs;
      const heartbeats = counts.get(startMs) ?? 0;
      return {
        start: new Date(startMs).toISOString(),
        status: heartbeats > 0 ? ('online' as const) : ('offline' as const),
        heartbeats,
      };
    });

    return {
      screenId,
      granularity,
      generatedAt: new Date().toISOString(),
      buckets,
    };
  }

  /**
   * Uptime as a fraction in [0, 1] for a single screen over `windowSeconds`.
   * Dispatches to the heartbeat-trail path or the legacy last_seen_at path
   * based on the feature flag.
   */
  private async uptimeFraction(
    screenId: string,
    windowSeconds: number,
  ): Promise<number> {
    if (!this.useHeartbeatTrail) {
      return this.legacyUptimeFraction(screenId, windowSeconds);
    }
    const cutoff = new Date(Date.now() - windowSeconds * 1000);
    let actual = 0;
    try {
      actual = await this.heartbeatRepo.count({
        where: { screenId, receivedAt: MoreThanOrEqual(cutoff) },
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Heartbeat-trail count failed for screen ' +
          screenId +
          ' (falling back to legacy): ' +
          err.message,
      );
      return this.legacyUptimeFraction(screenId, windowSeconds);
    }
    // Phase 3.3 — the gateway writes one trail row per
    // HEARTBEAT_TRAIL_SAMPLING_FACTOR beats, so the expected count divides by
    // cadence × factor (computed once in the constructor), keeping uptime
    // truthful under the sampled trail.
    const expected = Math.max(
      1,
      Math.floor(windowSeconds / this.trailExpectedSpacingSeconds),
    );
    return Math.min(1, actual / expected);
  }

  /**
   * Pre-6.2 approximation, retained as the rollback path. If
   * `last_seen_at` is within `SCREEN_UPTIME_FRESHNESS_SECONDS` we treat the
   * screen as fully up; otherwise the gap between now and `last_seen_at` is
   * the missing segment of the window.
   */
  private async legacyUptimeFraction(
    screenId: string,
    windowSeconds: number,
  ): Promise<number> {
    const screen = await this.screenRepo.findOne({ where: { id: screenId } });
    if (!screen) return 0;
    const now = Date.now();
    const lastSeen = screen.lastSeenAt ? screen.lastSeenAt.getTime() : null;
    const upRightNow =
      lastSeen !== null &&
      now - lastSeen <= SCREEN_UPTIME_FRESHNESS_SECONDS * 1000;
    if (upRightNow) return 1;
    if (lastSeen === null) return 0;
    const gapSec = Math.floor((now - lastSeen) / 1000);
    const missing = Math.max(0, Math.min(gapSec, windowSeconds));
    return Math.max(0, (windowSeconds - missing) / windowSeconds);
  }

  /**
   * Mean 7-day uptime fraction across every screen in the org, converted to
   * a percent. When there are no screens the answer is 0. When the trail
   * is disabled we fall back to "what fraction of screens are up right now"
   * as a cheap proxy — identical to `onlinePercent`.
   */
  private async computeAvgUptimePercent7d(
    orgId: string,
    totalScreens: number,
    onlinePercent: number,
  ): Promise<number> {
    if (totalScreens === 0) return 0;
    if (!this.useHeartbeatTrail) {
      return onlinePercent;
    }

    const screens = await this.screenRepo.find({
      where: { organizationId: orgId },
      select: ['id'],
    });
    if (screens.length === 0) return 0;

    const windowSeconds = 7 * 24 * 60 * 60;
    let total = 0;
    for (const s of screens) {
      total += await this.uptimeFraction(s.id, windowSeconds);
    }
    const mean = total / screens.length;
    return Math.round(mean * 100);
  }

  // ------------------------------------------------------------------
  // Proof-of-play — keyset paged
  // ------------------------------------------------------------------

  async proofOfPlay(
    orgId: string,
    filter: ProofOfPlayFilter,
    cursor: string | undefined,
    pageSize: number = DEFAULT_PROOF_OF_PLAY_PAGE_SIZE,
  ): Promise<ProofOfPlayPage> {
    const limit = Math.max(1, Math.min(500, Math.floor(pageSize)));

    const qb = this.playEventRepo
      .createQueryBuilder('pe')
      .where('pe.organizationId = :orgId', { orgId })
      .orderBy('pe.startedAt', 'DESC')
      .addOrderBy('pe.id', 'DESC')
      .take(limit + 1);

    applyFilter(qb, filter);

    if (cursor !== undefined && cursor.length > 0) {
      const decoded = decodeCursor(cursor);
      qb.andWhere(
        '(pe.startedAt < :cStartedAt OR (pe.startedAt = :cStartedAt AND pe.id < :cId))',
        { cStartedAt: decoded.startedAt, cId: decoded.id },
      );
    }

    const rows = await qb.getMany();

    let nextCursor: string | null = null;
    let items = rows;
    if (rows.length > limit) {
      items = rows.slice(0, limit);
      const last = items[items.length - 1];
      nextCursor = encodeCursor({
        startedAt: last.startedAt.toISOString(),
        id: last.id,
      });
    }

    const screenIds = Array.from(new Set(items.map((r) => r.screenId)));
    const designIds = Array.from(
      new Set(
        items
          .map((r) => r.designId)
          .filter((id): id is string => id !== null),
      ),
    );
    const [screenNames, designNames] = await Promise.all([
      this.screenNamesForIds(orgId, screenIds),
      this.designNamesForIds(orgId, designIds),
    ]);

    return {
      items: items.map((e) => toRow(e, screenNames, designNames)),
      nextCursor,
    };
  }

  /**
   * Org-scoped `screenId -> name` lookup for the {@link PlayEventRow} name
   * join. Filtered by `organizationId` (Rule 6) even though every id
   * already came from an org-scoped `play_events` row — defense in depth
   * against a screen id that no longer belongs to this org (deleted +
   * recreated elsewhere is not possible today, but the guard is free).
   */
  private async screenNamesForIds(
    orgId: string,
    ids: string[],
  ): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.screenRepo.find({
      where: { organizationId: orgId, id: In(ids) },
      select: ['id', 'name'],
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /**
   * Org-scoped `designId -> name` lookup for the {@link PlayEventRow} name
   * join. `designRepo` is `undefined` only in cut-down unit-test rigs; in
   * that case every row's `designName` resolves to `null` rather than
   * throwing (mirrors the per-screen uptime "never let one bad lookup break
   * the page" pattern elsewhere in this service).
   */
  private async designNamesForIds(
    orgId: string,
    ids: string[],
  ): Promise<Map<string, string>> {
    if (ids.length === 0 || !this.designRepo) return new Map();
    const rows = await this.designRepo.find({
      where: { organizationId: orgId, id: In(ids) },
      select: ['id', 'name'],
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  // ------------------------------------------------------------------
  // Proof-of-play — CSV streaming
  // ------------------------------------------------------------------

  /**
   * Stream the CSV as a Node `Readable`. The stream pulls rows from the DB
   * in batches of 1000 to keep memory flat regardless of how many events
   * match the filter. `StreamableFile` in the controller wires this into
   * the HTTP response body.
   */
  proofOfPlayCsvStream(
    orgId: string,
    filter: ProofOfPlayFilter,
  ): Readable {
    const CHUNK = 1000;
    const repo = this.playEventRepo;
    const logger = this.logger;

    let lastStartedAt: Date | null = null;
    let lastId: string | null = null;
    let ended = false;
    let headerSent = false;
    let inflight = false;

    return new Readable({
      read(): void {
        if (ended || inflight) return;
        inflight = true;

        if (!headerSent) {
          headerSent = true;
          this.push(
            'id,organization_id,screen_id,design_id,playlist_id,playlist_item_id,started_at,duration_seconds,ended_reason\n',
          );
        }

        const runBatch = async (): Promise<void> => {
          const qb = repo
            .createQueryBuilder('pe')
            .where('pe.organizationId = :orgId', { orgId })
            .orderBy('pe.startedAt', 'DESC')
            .addOrderBy('pe.id', 'DESC')
            .take(CHUNK);

          applyFilter(qb, filter);

          if (lastStartedAt !== null && lastId !== null) {
            qb.andWhere(
              '(pe.startedAt < :cStartedAt OR (pe.startedAt = :cStartedAt AND pe.id < :cId))',
              { cStartedAt: lastStartedAt, cId: lastId },
            );
          }

          const rows = await qb.getMany();
          if (rows.length === 0) {
            ended = true;
            this.push(null);
            return;
          }

          for (const row of rows) {
            this.push(toCsvLine(row));
          }
          const last = rows[rows.length - 1];
          lastStartedAt = last.startedAt;
          lastId = last.id;
          if (rows.length < CHUNK) {
            ended = true;
            this.push(null);
          }
        };

        runBatch()
          .catch((error: unknown) => {
            const err = error instanceof Error ? error : new Error(String(error));
            logger.error('CSV stream failed: ' + err.message, err.stack);
            this.destroy(err);
          })
          .finally(() => {
            inflight = false;
          });
      },
    });
  }

  // ------------------------------------------------------------------
  // Internals
  // ------------------------------------------------------------------

  private dashboardCacheKey(orgId: string): string {
    return 'analytics:dashboard:' + orgId;
  }
}

// ------------------------------------------------------------------
// Helpers (module-private)
// ------------------------------------------------------------------

function applyFilter(
  qb: import('typeorm').SelectQueryBuilder<PlayEventEntity>,
  filter: ProofOfPlayFilter,
): void {
  if (filter.from !== undefined) {
    qb.andWhere('pe.startedAt >= :from', { from: filter.from });
  }
  if (filter.to !== undefined) {
    qb.andWhere('pe.startedAt < :to', { to: filter.to });
  }
  if (filter.screenId !== undefined) {
    qb.andWhere('pe.screenId = :screenId', { screenId: filter.screenId });
  }
  if (filter.designId !== undefined) {
    qb.andWhere('pe.designId = :designId', { designId: filter.designId });
  }
}

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function encodeCursor(cursor: ProofOfPlayCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): ProofOfPlayCursor {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as unknown;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof (parsed as ProofOfPlayCursor).startedAt !== 'string' ||
      typeof (parsed as ProofOfPlayCursor).id !== 'string'
    ) {
      throw new Error('cursor shape invalid');
    }
    return parsed as ProofOfPlayCursor;
  } catch {
    throw new BadRequestException('Invalid pagination cursor');
  }
}

function toRow(
  e: PlayEventEntity,
  screenNames: Map<string, string>,
  designNames: Map<string, string>,
): PlayEventRow {
  return {
    id: e.id,
    organizationId: e.organizationId,
    screenId: e.screenId,
    designId: e.designId,
    playlistId: e.playlistId,
    playlistItemId: e.playlistItemId,
    startedAt: e.startedAt.toISOString(),
    durationSeconds: e.durationSeconds,
    endedReason: e.endedReason,
    screenName: screenNames.get(e.screenId) ?? null,
    designName: e.designId ? (designNames.get(e.designId) ?? null) : null,
  };
}

function toCsvLine(e: PlayEventEntity): string {
  const cells = [
    e.id,
    e.organizationId,
    e.screenId,
    e.designId ?? '',
    e.playlistId ?? '',
    e.playlistItemId ?? '',
    e.startedAt.toISOString(),
    String(e.durationSeconds),
    e.endedReason,
  ];
  return cells.map(csvEscape).join(',') + '\n';
}

function csvEscape(value: string): string {
  if (value.length === 0) return '';
  if (/[",\n\r]/.test(value)) {
    return '"' + value.replace(/"/g, '""') + '"';
  }
  return value;
}

function safeParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function isDashboardStats(value: unknown): value is DashboardStats {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.totalScreens === 'number' &&
    typeof v.onlineScreens === 'number' &&
    typeof v.onlinePercent === 'number' &&
    typeof v.playsToday === 'number' &&
    typeof v.totalPlays7d === 'number' &&
    typeof v.avgUptimePercent7d === 'number'
  );
}

// Touch imports that the linter would otherwise flag as unused while letting
// consumers see the full toolkit of TypeORM operators available if they open
// this file as a reference. `In` is genuinely used above (screen/design name
// batch lookups).
void Between;
void LessThan;
void Not;
