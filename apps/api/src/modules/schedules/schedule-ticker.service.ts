import {
  forwardRef,
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type Redis from 'ioredis';
import { In, Repository } from 'typeorm';
import { ScreenStatus } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import { Organization } from '../organizations/entities/organization.entity';
import { Screen } from '../screens/entities/screen.entity';
import { ScreensService } from '../screens/screens.service';

/**
 * Server-side authoritative schedule ticker (Decision #79).
 *
 * Every `SCHEDULE_TICK_INTERVAL_MS` (default 60s) the ticker walks every
 * non-offline screen in TWO phases (Performance Plan 3.1):
 *
 *  1. Identity phase — `ScreensService.resolveContentIdentityForScreen`
 *     computes the {scheduleId, contentKind, contentId} tuple WITHOUT
 *     loading playlist items / compositions / canvases and diffs it against
 *     the Redis-cached "last pushed" snapshot. At idle nothing changed and
 *     the evaluation ends here.
 *  2. Full phase — only when the identity changed, the pre-existing
 *     `resolveActiveContentForScreen` + `content:updated` WS push runs,
 *     unchanged. Reuses the existing gateway fan-out — no new WS topic.
 *
 * Each distinct org row is preloaded ONCE per tick and threaded into the
 * resolver (suspension check + timezone), replacing the former 1–2 org
 * lookups per screen.
 *
 * Kickable: `SchedulesService` calls `notifyScheduleMaybeChanged` on write,
 * which funnels through `ScreensService.notifyScheduleMaybeChanged` and
 * lands here as `requestScreenCheck(orgId, screenIds)` — the named screens
 * are re-evaluated in-band before the next scheduled tick.
 */
const DEFAULT_INTERVAL_MS = 60_000;
const CACHE_PREFIX = 'schedule:last-pushed:';
const CACHE_TTL_SEC = 24 * 60 * 60; // 24h

interface LastPushedSnapshot {
  scheduleId: string | null;
  contentKind: 'design' | 'playlist' | 'livestream' | 'videowall' | 'sleep' | null;
  contentId: string | null;
}

@Injectable()
export class ScheduleTickerService
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(ScheduleTickerService.name);
  private readonly intervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly adhocQueue = new Set<string>(); // screenIds requested out-of-band

  constructor(
    @Inject(forwardRef(() => ScreensService))
    private readonly screensService: ScreensService,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    // Appended LAST so the positional constructor mocks in unit tests only
    // ever grow at the end (same convention as ScreensService).
    private readonly config: ConfigService<EnvConfig, true>,
  ) {
    this.intervalMs =
      Number(process.env['SCHEDULE_TICK_INTERVAL_MS']) || DEFAULT_INTERVAL_MS;
  }

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21): the 60s full-fleet
    // content re-resolve is the single largest idle Postgres consumer, so a
    // secondary full-app container (the recorder) must not run a duplicate.
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'Schedule ticker not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    this.timer = setInterval(() => {
      this.tick().catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'ScheduleTickerService tick failed: ' + err.message,
          err.stack,
        );
      });
    }, this.intervalMs);
    // Kick an immediate tick so screens get scheduled content within a few
    // seconds of API start instead of `intervalMs` later.
    setTimeout(() => {
      this.tick().catch(() => undefined);
    }, 500);
    this.logger.log(
      'Schedule ticker armed (interval=' + String(this.intervalMs) + 'ms)',
    );
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Called via `ScreensService.notifyScheduleMaybeChanged` on schedule writes. */
  requestScreenCheck(screenIds: string[]): void {
    for (const id of screenIds) this.adhocQueue.add(id);
    // Fire a micro-tick that evaluates only the queued screens so admin
    // writes propagate instantly without waiting up to 60s.
    setTimeout(() => {
      this.tickAdhoc().catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'ScheduleTickerService ad-hoc tick failed: ' + err.message,
        );
      });
    }, 0);
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const screens = await this.screenRepo.find({
        where: [
          { status: ScreenStatus.ONLINE },
          { status: ScreenStatus.PAIRING },
        ],
        select: { id: true, organizationId: true },
      });
      // Org preload (Performance Plan 3.1): ONE query loads every distinct
      // org this tick touches; the resolver then reuses the row for both the
      // suspension check and the timezone lookup instead of hitting Postgres
      // once or twice per screen.
      const orgs = await this.preloadOrganizations(
        screens.map((s) => s.organizationId),
      );
      for (const screen of screens) {
        await this.evaluateScreen(
          screen.organizationId,
          screen.id,
          orgs.get(screen.organizationId),
        );
      }
    } finally {
      this.running = false;
    }
  }

  /**
   * Load each distinct org row once per tick (suspension flag + timezone
   * settings). Best-effort and fail-open: on a read error the map comes back
   * empty (log + continue) and the resolver falls back to its own per-screen
   * org lookup — which itself fails open, so a transient read error can
   * never blank a healthy fleet.
   */
  private async preloadOrganizations(
    orgIds: string[],
  ): Promise<Map<string, Organization>> {
    const map = new Map<string, Organization>();
    const distinct = Array.from(new Set(orgIds));
    if (distinct.length === 0) return map;
    try {
      const rows = await this.screenRepo.manager.find(Organization, {
        where: { id: In(distinct) },
      });
      for (const row of rows) map.set(row.id, row);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Org preload failed, falling back to per-screen org lookups: ' +
          err.message,
      );
    }
    return map;
  }

  private async tickAdhoc(): Promise<void> {
    const queued = Array.from(this.adhocQueue);
    this.adhocQueue.clear();
    for (const screenId of queued) {
      const screen = await this.screenRepo.findOne({
        where: { id: screenId },
        select: { id: true, organizationId: true },
      });
      if (!screen) continue;
      await this.evaluateScreen(screen.organizationId, screen.id);
    }
  }

  /**
   * Two-phase evaluation (Performance Plan 3.1).
   *
   * Phase 1 (every tick, cheap): the identity resolution computes the
   * {scheduleId, contentKind, contentId} tuple without loading playlist
   * items / compositions / canvases and diffs it against the Redis
   * "last pushed" snapshot. At idle nothing changed → done.
   *
   * Phase 2 (only on an identity change): the pre-existing full resolution
   * + `content:updated` push, unchanged — and the Redis snapshot is written
   * from the FULL result, which stays authoritative if content moved
   * between the phases (any residual skew self-heals next tick).
   *
   * `org` is the tick-preloaded org row (optional — the ad-hoc path passes
   * none and the resolver falls back to its own lookup, as before).
   */
  private async evaluateScreen(
    orgId: string,
    screenId: string,
    org?: Organization,
  ): Promise<void> {
    const identity = await this.screensService.resolveContentIdentityForScreen(
      orgId,
      screenId,
      { org },
    );
    const cacheKey = CACHE_PREFIX + screenId;
    const prevRaw = await this.redis.get(cacheKey);
    const prev = prevRaw ? (JSON.parse(prevRaw) as LastPushedSnapshot) : null;

    const unchanged =
      prev &&
      prev.scheduleId === identity.scheduleId &&
      prev.contentKind === identity.contentKind &&
      prev.contentId === identity.contentId;
    if (unchanged) return;

    // Change detected — full resolve + emit.
    const resolved = await this.screensService.resolveActiveContentForScreen(
      orgId,
      screenId,
      { org },
    );
    const next: LastPushedSnapshot = {
      scheduleId: resolved.scheduleId,
      contentKind: resolved.payload?.kind ?? null,
      contentId: ScreensService.contentIdentityIdOf(resolved.payload),
    };
    if (resolved.payload) {
      this.screensService.emitContentUpdatedPayload(screenId, resolved.payload);
    }
    await this.redis.set(
      cacheKey,
      JSON.stringify(next),
      'EX',
      CACHE_TTL_SEC,
    );
    this.logger.log(
      'ScheduleTickerService: screen ' +
        screenId +
        ' winner=' +
        (next.scheduleId ?? 'null') +
        ' kind=' +
        (next.contentKind ?? 'null'),
    );
  }
}
