import {
  forwardRef,
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { Repository } from 'typeorm';
import type { ResolvedPlaylist, VideoWallTick, VideoWallTickRegion } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { PlaylistChangedSignalService } from '../../common/signals/playlist-changed-signal.service';
import { VideoWallWakeSignalService } from '../../common/signals/video-wall-wake-signal.service';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import { PlaylistsService } from '../playlists/playlists.service';
import { ScreensGateway } from '../screens/gateways/screens.gateway';
import { VideoWall } from './entities/video-wall.entity';
import { VideoWallTile } from './entities/video-wall-tile.entity';

/**
 * Server-side authoritative video-wall clock ticker (Phase 8 camera model).
 *
 * Modeled on {@link ScheduleTickerService}. When VIDEOWALL_CLOCK_SYNC is on,
 * every VIDEOWALL_TICK_INTERVAL_MS (default 1s) the ticker:
 *
 *  1. Finds every video wall that has ≥1 ONLINE tile.
 *  2. For each, computes — from the wall's immutable `createdAt` epoch
 *     anchor and each zone playlist's resolved item durations — the item
 *     that should be on-screen *right now* and when it started.
 *  3. Emits one `videowall:tick` per wall to its `videowall:<id>` room.
 *
 * The position math is fully deterministic from `(epoch, now, durations)`,
 * so the player can independently reproduce the same answer from
 * `ResolvedVideoWall.syncEpochMs` — the tick is a *correction* signal that
 * pulls drifted zones back into alignment, not the sole source of advance.
 *
 * Cross-replica single-emit: each tick grabs a short-lived Redis leader
 * lock (`SET videowall:tick:lock <replicaId> NX PX ...`). Only the winning
 * replica emits this tick. The lock TTL is < the interval so it self-heals
 * if a leader dies mid-tick. If Redis is unreachable the ticker falls back
 * to emitting unconditionally — duplicate emits are idempotent (the payload
 * is a pure function of wall-clock time) and the socket.io Redis adapter
 * fans a single emit to every screen regardless of which replica sent it.
 *
 * Strict no-op when the flag is off: the interval is never armed.
 *
 * Dormant mode: a wall with no online tile has no listener, so once a probe
 * observes ZERO active walls the ticker goes dormant — subsequent ticks skip
 * BOTH the Redis lock SET and the Postgres join entirely (idle cost drops
 * from 1/s to ~1/min for each). While dormant, a REAL probe still runs every
 * {@link DORMANT_PROBE_INTERVAL_MS} (reconciliation — e.g. a tile flipped
 * online via ANOTHER replica's gateway, since the wake signal below is
 * in-process only). When THIS replica's ScreensGateway sees a tile connect it
 * fires {@link VideoWallWakeSignalService}, forcing the very next tick to
 * probe — so a wall waking up on this node resumes 1s ticking within one
 * interval, while a wall waking on a sibling replica is picked up by that
 * replica instantly and by this one within ≤60s. The interval itself keeps
 * running (a no-op tick is pure in-process arithmetic); no timers are added
 * or re-armed. Active-wall behavior is unchanged: same lock TTL, same 1s
 * cadence, same per-wall emits.
 *
 * Zone-playlist cache (perf Phase 3.4): resolving every zone's playlist on
 * every tick re-ran the full playlist → item → composition resolution chain
 * each second (~100+ queries/s for one 2-zone wall with 10-item playlists)
 * only to read item durations that almost never change. `tickWall` now goes
 * through an in-process read-through cache keyed by playlistId (entry =
 * resolved playlist + fetchedAt). Design: **TTL + event invalidation** —
 *  - a cache hit costs ZERO playlist DB work for that zone; a miss or
 *    expiry does exactly one `resolveForPlayer`, then serves every tick
 *    until invalidated;
 *  - {@link PlaylistChangedSignalService} — fired from the single chokepoint
 *    every playlist write path funnels through
 *    (`PlaylistsService.fanOutPlaylistUpdated`, which also covers the
 *    composition live-binding fan-out) — drops the edited playlist's entry
 *    the moment it changes on THIS replica;
 *  - the TTL ({@link PLAYLIST_CACHE_TTL_MS} = 5s) bounds staleness for
 *    writes handled by ANOTHER replica (the signal is in-process only,
 *    mirroring the wake signal's accepted cross-replica bound).
 * Staleness bound: a tick may anchor its corrections on item durations at
 * most 5s old (next tick after the signal on the writing replica). That is
 * safe because the tick carries only `{currentItemIndex, itemStartedAtMs}`
 * corrections — players fetch actual content via their own config path — so
 * a stale duration set mis-anchors corrections for at most the bound, then
 * self-heals. A failed or null resolve is NEVER cached. The cache is
 * bounded: each active tick sweeps entries no active wall's zone references,
 * and the whole cache is cleared on the dormancy transition so a resumed
 * ticker always starts cold.
 */
const DEFAULT_INTERVAL_MS = 1000;
/** While dormant, run a real probe (lock + DB query) at most this often. */
const DORMANT_PROBE_INTERVAL_MS = 60_000;
/**
 * How long a cached resolved zone playlist may keep serving ticks absent an
 * invalidation signal. This is the worst-case correction-staleness bound for
 * playlist edits handled by another replica (see the class doc).
 */
const PLAYLIST_CACHE_TTL_MS = 5_000;
const LOCK_KEY = 'videowall:tick:lock';

/** One zone-playlist cache entry: the resolved payload + when it was fetched. */
interface CachedZonePlaylist {
  playlistId: string;
  resolved: ResolvedPlaylist;
  fetchedAt: number;
}

@Injectable()
export class VideoWallTickerService
  implements OnModuleInit, OnApplicationShutdown, OnModuleDestroy
{
  private readonly logger = new Logger(VideoWallTickerService.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  /** Per-process identity for the Redis leader lock. */
  private readonly replicaId = randomUUID();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  /**
   * True after a probe observed zero active walls: per-second Redis/DB work
   * is paused until a wake signal or the next reconciliation probe.
   */
  private dormant = false;
  /** Epoch ms of the last REAL probe (lock attempt + wall query). */
  private lastProbeAtMs = 0;
  /**
   * Set by the in-process wake signal (a tile came online on THIS replica);
   * forces the next tick to probe regardless of the reconciliation clock.
   */
  private wakeRequested = false;
  /** Unsubscribe handle for the wake signal; cleared with the timer. */
  private unsubscribeWake: (() => void) | null = null;
  /**
   * Zone-playlist read-through cache (perf Phase 3.4 — see the class doc).
   * Keyed by organizationId + playlistId; entries expire after {@link PLAYLIST_CACHE_TTL_MS},
   * are invalidated by the playlist-changed signal, swept each active tick
   * against the active zone set, and cleared on the dormancy transition.
   */
  private readonly zonePlaylistCache = new Map<string, CachedZonePlaylist>();
  /** Unsubscribe handle for the playlist-changed signal; cleared with the timer. */
  private unsubscribePlaylistChanged: (() => void) | null = null;

  constructor(
    @InjectRepository(VideoWall)
    private readonly videoWallRepo: Repository<VideoWall>,
    @Inject(forwardRef(() => PlaylistsService))
    private readonly playlists: PlaylistsService,
    @Inject(forwardRef(() => ScreensGateway))
    private readonly gateway: ScreensGateway,
    private readonly config: ConfigService<EnvConfig, true>,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly wakeSignal: VideoWallWakeSignalService,
    private readonly playlistChangedSignal: PlaylistChangedSignalService,
  ) {
    this.enabled = this.config.get('VIDEOWALL_CLOCK_SYNC', { infer: true });
    this.intervalMs =
      this.config.get('VIDEOWALL_TICK_INTERVAL_MS', { infer: true }) || DEFAULT_INTERVAL_MS;
  }

  onModuleInit(): void {
    // Strict no-op when the flag is off — the interval is never armed.
    if (!this.enabled) {
      this.logger.log('VideoWall ticker disabled (VIDEOWALL_CLOCK_SYNC=false) — not armed');
      return;
    }
    // Instant wake: the screens gateway fires this when a tile comes online
    // on THIS replica, so a dormant ticker probes on its very next tick
    // instead of waiting out the reconciliation window.
    this.unsubscribeWake = this.wakeSignal.subscribe(() => {
      this.wakeRequested = true;
    });
    // Instant cache invalidation: any playlist write on THIS replica drops
    // exactly that playlist's cached resolution, so the very next tick
    // re-resolves it (edits on OTHER replicas are healed by the TTL).
    this.unsubscribePlaylistChanged = this.playlistChangedSignal.subscribe((playlistId) => {
      for (const [key, cached] of this.zonePlaylistCache) {
        if (cached.playlistId === playlistId) this.zonePlaylistCache.delete(key);
      }
    });
    this.timer = setInterval(() => {
      this.tick().catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn('VideoWall ticker tick failed: ' + err.message);
      });
    }, this.intervalMs);
    this.logger.log('VideoWall ticker armed (interval=' + String(this.intervalMs) + 'ms)');
  }

  onApplicationShutdown(): void {
    this.clearTimer();
  }

  onModuleDestroy(): void {
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.unsubscribeWake) {
      this.unsubscribeWake();
      this.unsubscribeWake = null;
    }
    if (this.unsubscribePlaylistChanged) {
      this.unsubscribePlaylistChanged();
      this.unsubscribePlaylistChanged = null;
    }
    this.zonePlaylistCache.clear();
  }

  /**
   * One tick. Wrapped so any failure is logged and swallowed — a tick error
   * must never crash the interval. Re-entrancy guard skips a tick if the
   * previous one is still resolving (a slow DB / resolve cycle).
   */
  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // Dormant gate: no wall had an online tile at the last probe, so skip
      // BOTH the Redis lock SET and the Postgres join. A real probe still
      // runs when the wake signal fired (a tile came online on this replica)
      // or the reconciliation window elapsed (covers tiles flipped online via
      // ANOTHER replica — the wake signal is in-process only).
      if (
        this.dormant &&
        !this.wakeRequested &&
        Date.now() - this.lastProbeAtMs < DORMANT_PROBE_INTERVAL_MS
      ) {
        return;
      }

      // Cross-replica single-emit: only the lock winner emits this tick.
      const isLeader = await this.acquireTickLock();
      this.lastProbeAtMs = Date.now();
      // Lost the lock: another replica owns this tick. Keep `wakeRequested`
      // as-is so a pending wake retries next tick (the lock TTL < interval,
      // so a dormant fleet converges within a tick or two).
      if (!isLeader) return;

      const walls = await this.findActiveVideoWalls();
      this.wakeRequested = false;
      if (walls.length === 0) {
        if (!this.dormant) {
          this.dormant = true;
          // A dormant ticker holds no cache: nothing refreshes while ticks
          // are skipped, so anything kept here would resume STALE. Cleared
          // on the transition; nothing repopulates it until walls return.
          this.zonePlaylistCache.clear();
          this.logger.log(
            'VideoWall ticker dormant — no wall has an online tile; probing every ' +
              String(DORMANT_PROBE_INTERVAL_MS) +
              'ms until one comes online',
          );
        }
        return;
      }
      if (this.dormant) {
        this.dormant = false;
        this.logger.log(
          'VideoWall ticker resumed — ' + String(walls.length) + ' wall(s) with online tiles',
        );
      }

      // Bound the cache to what is actually on air BEFORE resolving: a
      // deleted wall, an unbound zone, or a wall whose tiles all went
      // offline drops its orphaned entries on this very tick.
      this.sweepZonePlaylistCache(walls);

      const serverNow = Date.now();
      for (const wall of walls) {
        await this.tickWall(wall, serverNow);
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('VideoWall ticker tick body failed: ' + err.message);
    } finally {
      this.running = false;
    }
  }

  /**
   * Acquire the per-tick leader lock. Returns true when this replica won
   * (and should emit). On any Redis failure, returns true and logs — we
   * prefer a duplicate idempotent emit over a missed tick (see class doc).
   */
  private async acquireTickLock(): Promise<boolean> {
    try {
      const ttlMs = Math.max(1, Math.floor(this.intervalMs * 0.9));
      const result = await this.redis.set(LOCK_KEY, this.replicaId, 'PX', ttlMs, 'NX');
      return result === 'OK';
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('VideoWall tick lock unavailable, emitting unconditionally: ' + err.message);
      return true;
    }
  }

  /**
   * Distinct video walls that currently have ≥1 ONLINE tile. A wall with
   * no online panels is skipped — no one is listening.
   */
  private async findActiveVideoWalls(): Promise<VideoWall[]> {
    const rows = await this.videoWallRepo
      .createQueryBuilder('w')
      .innerJoin(VideoWallTile, 't', "t.video_wall_id = w.id AND t.status = 'online'")
      .distinct(true)
      .getMany();
    return rows;
  }

  /**
   * Build and emit one wall's tick. Per-wall failures are isolated, and a
   * zone whose playlist resolve fails is isolated further: it is logged and
   * skipped (no region this tick, retried next tick — never cached) while
   * the wall's OTHER zones still get their correction. (Pre-cache, a single
   * zone's resolve error aborted the whole wall's emit; emitting the
   * surviving zones is strictly more information for the players.)
   */
  private async tickWall(wall: VideoWall, serverNow: number): Promise<void> {
    try {
      const epoch = wall.createdAt.getTime();
      const regions: VideoWallTickRegion[] = [];

      for (const zone of wall.zones) {
        if (!zone.playlistId) continue;
        let resolved: ResolvedPlaylist | null;
        try {
          resolved = await this.resolveZonePlaylist(
            wall.organizationId,
            zone.playlistId,
            serverNow,
          );
        } catch (error: unknown) {
          const err = error instanceof Error ? error : new Error(String(error));
          this.logger.warn(
            'VideoWall ticker resolve failed for zone ' +
              zone.id +
              ' (playlist ' +
              zone.playlistId +
              ') on wall ' +
              wall.id +
              ': ' +
              err.message,
          );
          continue;
        }
        if (!resolved || resolved.items.length === 0) continue;
        const position = computeRegionPosition(resolved, epoch, serverNow);
        regions.push({
          zoneId: zone.id,
          playlistId: zone.playlistId,
          currentItemIndex: position.currentItemIndex,
          itemStartedAtMs: position.itemStartedAtMs,
        });
      }

      const tick: VideoWallTick = {
        videoWallId: wall.id,
        serverTimeMs: serverNow,
        regions,
      };
      this.gateway.emitVideoWallTick(wall.id, tick);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('VideoWall ticker failed for wall ' + wall.id + ': ' + err.message);
    }
  }

  /**
   * Read-through cache in front of `PlaylistsService.resolveForPlayer`.
   * Hit (entry younger than {@link PLAYLIST_CACHE_TTL_MS}): ZERO playlist DB
   * work. Miss/expiry: exactly one resolve, cached only on success — a throw
   * propagates uncached and a null (playlist gone) returns uncached, so both
   * retry on the next tick exactly like the uncached path did.
   */
  private async resolveZonePlaylist(
    orgId: string,
    playlistId: string,
    now: number,
  ): Promise<ResolvedPlaylist | null> {
    const key = orgId + ':' + playlistId;
    const hit = this.zonePlaylistCache.get(key);
    if (hit && now - hit.fetchedAt < PLAYLIST_CACHE_TTL_MS) {
      return hit.resolved;
    }
    const resolved = await this.playlists.resolveForPlayer(orgId, playlistId);
    if (!resolved) {
      // Playlist vanished: drop any expired remnant, never cache the miss.
      this.zonePlaylistCache.delete(key);
      return null;
    }
    this.zonePlaylistCache.set(key, { playlistId, resolved, fetchedAt: now });
    return resolved;
  }

  /**
   * Drop every cache entry whose playlist no ACTIVE wall's zone references,
   * keeping the cache bounded by the live zone set (walls at rest cost
   * nothing; the map can never outgrow the playlists actually on air).
   */
  private sweepZonePlaylistCache(walls: VideoWall[]): void {
    if (this.zonePlaylistCache.size === 0) return;
    const referenced = new Set<string>();
    for (const wall of walls) {
      for (const zone of wall.zones) {
        if (zone.playlistId) referenced.add(wall.organizationId + ':' + zone.playlistId);
      }
    }
    for (const key of this.zonePlaylistCache.keys()) {
      if (!referenced.has(key)) {
        this.zonePlaylistCache.delete(key);
      }
    }
  }
}

/** The deterministic playback position of one zone at a given instant. */
export interface RegionPosition {
  currentItemIndex: number;
  itemStartedAtMs: number;
}

/**
 * Deterministically compute which item of a resolved playlist should be
 * on-screen at `serverNow`, given the wall's fixed `epoch` anchor.
 *
 * The loop length is the sum of every item's bounded duration. An
 * unbounded item (`durationSeconds` null or ≤ 0 — livestream / hold) has no
 * boundary, so the loop *stops advancing* at it: the playlist holds on that
 * item indefinitely, `itemStartedAtMs` is the epoch (it has played since the
 * loop reached it), and `elapsed` math never crosses it. This mirrors the
 * player's PlaylistRunner, which schedules no auto-advance for a null/≤0
 * duration.
 *
 * Exported for direct unit testing of the formula.
 */
export function computeRegionPosition(
  playlist: ResolvedPlaylist,
  epoch: number,
  serverNow: number,
): RegionPosition {
  const items = playlist.items;
  // Cumulative bounded duration walked from item 0. We stop at the first
  // unbounded item: everything from there on never plays in a finite loop.
  let totalLoopMs = 0;
  let firstUnboundedIndex = -1;
  for (let i = 0; i < items.length; i += 1) {
    const dur = items[i].durationSeconds;
    if (dur === null || dur <= 0) {
      firstUnboundedIndex = i;
      break;
    }
    totalLoopMs += Math.round(dur * 1000);
  }

  // The whole playlist is unbounded at item 0, or every item summed to a
  // zero-length loop: hold on the first item from the epoch.
  if (firstUnboundedIndex === 0 || totalLoopMs <= 0) {
    return { currentItemIndex: 0, itemStartedAtMs: epoch };
  }

  const sinceEpoch = serverNow - epoch;
  // Guard a clock anchor in the future (shouldn't happen — createdAt is
  // always past) by clamping to the first item at the epoch.
  if (sinceEpoch <= 0) {
    return { currentItemIndex: 0, itemStartedAtMs: epoch };
  }

  const elapsed = sinceEpoch % totalLoopMs;
  // Walk the bounded prefix to find the item covering `elapsed`.
  const boundedCount = firstUnboundedIndex === -1 ? items.length : firstUnboundedIndex;
  let cumBefore = 0;
  for (let i = 0; i < boundedCount; i += 1) {
    const dur = items[i].durationSeconds;
    // boundedCount only spans bounded items, so dur is a positive number.
    const itemMs = Math.round((dur as number) * 1000);
    if (elapsed < cumBefore + itemMs) {
      return {
        currentItemIndex: i,
        itemStartedAtMs: serverNow - (elapsed - cumBefore),
      };
    }
    cumBefore += itemMs;
  }

  // Floating-point safety net: `elapsed < totalLoopMs` guarantees a hit
  // above, but fall back to the last bounded item if rounding slips.
  // `cumBefore` now equals the cumulative duration of all bounded items,
  // i.e. the start offset of where the last item ends; back it up by the
  // last item's duration to get that item's start.
  const lastIndex = boundedCount - 1;
  const lastItemMs = Math.round((items[lastIndex].durationSeconds as number) * 1000);
  const lastStartOffset = cumBefore - lastItemMs;
  return {
    currentItemIndex: lastIndex,
    itemStartedAtMs: serverNow - (elapsed - lastStartOffset),
  };
}
