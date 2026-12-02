import { Inject, Injectable, Logger } from '@nestjs/common';
import { Redis } from 'ioredis';
import type { PlayerPlayheadSample } from '@vewport/shared-types';
import { REDIS_CLIENT } from '../../../redis/redis.constants';
import type { ScreenNowPlayingEvent } from '../../../redis/redis.constants';
import { orgPresenceKey } from './screen-room.util';

/**
 * Phase 3.3 remainder — steady-state DB-write decimation for screen
 * heartbeats. Status TRANSITIONS write the `screens` row immediately;
 * unchanged-status keepalive beats write only every Kth beat (K = 2:
 * beats 1, 3, 5, … write; 2, 4, 6, … skip). Presence (this service) is the
 * authoritative FRESH store, updated on EVERY beat.
 *
 * INVARIANT: `validateEnv` (config/app.config.ts) enforces
 * OFFLINE_GRACE_MS ≥ 3 × PLAYER_HEARTBEAT_INTERVAL_SECONDS at boot, so with
 * K = 2 a live screen's DB `lastSeenAt` is never staler than 2 × cadence,
 * which is strictly inside the grace window — the offline-grace sweep
 * (deliberately DB-only) can never see a live screen as stale. Raising K
 * breaks that inequality: re-derive the boot guard in lockstep or healthy
 * screens will flap offline between decimated writes.
 */
export const HEARTBEAT_DB_WRITE_EVERY_N_BEATS = 2;

/**
 * JSON record stored per screen field in the org presence hash (Phase 3.3
 * remainder). Supersedes the historical bare-ISO-string value: presence is
 * now the authoritative FRESH store for liveness AND the player-reported
 * playhead, so the per-beat `screens` UPDATE (and its `metadata.playhead`
 * jsonb merge) could move off the hot path. A legacy bare-string value
 * parses to `null` (treated as "no record"), so the rollout needs no
 * migration — the first post-deploy beat rewrites the field.
 */
export interface ScreenPresenceBeat {
  /** Server receipt time of the last accepted heartbeat (ISO). */
  lastSeenAt: string;
  /** Status the beat carried (a `ScreenStatus` value for screens). */
  status: string;
  /** Beats recorded since this record was (re)created — drives the HTTP path's K-decimation. */
  beats: number;
  /** Last validated playhead sample, or null (tombstone / non-playlist content). */
  playhead: PlayerPlayheadSample | null;
}

/**
 * Result of {@link ScreenPresenceService.recordBeat}. Never thrown from —
 * Redis failures degrade to `persisted: false` / `previous: null` so a
 * heartbeat can never fail on presence, and callers FAIL OPEN (write the DB
 * unconditionally) when decimation state is unavailable.
 */
export interface RecordedPresenceBeat {
  current: ScreenPresenceBeat;
  previous: ScreenPresenceBeat | null;
  /**
   * WS contract (`screen:now-playing`): true when the beat's playhead
   * `itemId` differs from the previous presence itemId. A first beat (no
   * previous record) counts as changed exactly when an itemId is present.
   */
  itemChanged: boolean;
  /** False when the Redis write failed — callers fail open on DB decimation. */
  persisted: boolean;
}

/**
 * Narrow an untyped playhead value back into the {@link PlayerPlayheadSample}
 * wire shape. The value is whatever the last heartbeat carried under
 * `deviceInfo.playhead`: a real sample, the explicit `null` tombstone the
 * player ships for non-playlist content (Sprint 4.5 W4), an absent key
 * (pre-Sprint-4.1 players), or — defensively — arbitrary junk. Everything
 * that is not a structurally-valid sample maps to `null` so a fossilised or
 * malformed value can never surface as a live position. Exported as the ONE
 * narrowing shared by the presence write path and the now-playing resolver's
 * `metadata.playhead` fallback (ScreensService).
 */
export function parsePlayheadSample(
  value: unknown,
): PlayerPlayheadSample | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const itemId = record['itemId'];
  const index = record['index'];
  const elapsedMs = record['elapsedMs'];
  const lastAdvanceAtMs = record['lastAdvanceAtMs'];
  if (itemId !== null && typeof itemId !== 'string') return null;
  if (typeof index !== 'number' || !Number.isFinite(index)) return null;
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs)) {
    return null;
  }
  if (
    typeof lastAdvanceAtMs !== 'number' ||
    !Number.isFinite(lastAdvanceAtMs)
  ) {
    return null;
  }
  return {
    itemId: itemId ?? null,
    index,
    elapsedMs,
    lastAdvanceAtMs,
  };
}

/**
 * Map a validated presence playhead onto the `screen:now-playing` wire
 * shape (Phase 4.1 WS contract). Built purely from what the beat already
 * holds — the wire sample carries no duration, so `durationSeconds` is
 * always null here and the dashboard falls back to its resolved playlist
 * data for the bar length. A sample whose `itemId` was never assigned
 * (null) cannot satisfy the contract's `itemId: string` and maps to null.
 */
export function toNowPlayingEventPlayhead(
  sample: PlayerPlayheadSample | null,
): ScreenNowPlayingEvent['playhead'] {
  if (!sample || sample.itemId === null) return null;
  return {
    itemId: sample.itemId,
    positionSeconds: Math.max(0, Math.round(sample.elapsedMs / 1000)),
    durationSeconds: null,
  };
}

/** Narrow a raw presence hash value into a {@link ScreenPresenceBeat}, or null. */
function parsePresenceBeat(raw: string | null): ScreenPresenceBeat | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Legacy bare-ISO-string value (pre-Phase-3.3-remainder markOnline) or
    // junk — treated as "no record"; the next beat rewrites the field.
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const lastSeenAt = record['lastSeenAt'];
  const status = record['status'];
  const beats = record['beats'];
  if (typeof lastSeenAt !== 'string' || Number.isNaN(Date.parse(lastSeenAt))) {
    return null;
  }
  if (typeof status !== 'string') return null;
  if (typeof beats !== 'number' || !Number.isFinite(beats)) return null;
  return {
    lastSeenAt,
    status,
    beats,
    playhead: parsePlayheadSample(record['playhead']),
  };
}

/**
 * Redis-backed presence map of currently-connected screens, keyed per org so
 * the web dashboard can compute online/total without scanning the DB on every
 * page load. Hash field = screenId, hash value = a JSON
 * {@link ScreenPresenceBeat} (Phase 3.3 remainder — historically a bare ISO
 * connect timestamp).
 *
 * The map is authoritative for "is this screen WS-connected right now" AND —
 * since the Phase 3.3 remainder — for the FRESH per-beat state (`lastSeenAt`
 * + the player-reported playhead), letting the steady-state `screens` UPDATE
 * be decimated (see {@link HEARTBEAT_DB_WRITE_EVERY_N_BEATS}). It is
 * independent of the `screens.status` column which represents the slower
 * state machine (offline/pairing/online/error) and includes a 90s grace
 * window after disconnect (see OfflineGraceService + Decision #48).
 */
@Injectable()
export class ScreenPresenceService {
  private readonly logger = new Logger(ScreenPresenceService.name);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async markOnline(orgId: string, screenId: string): Promise<void> {
    // Connect-time seed: a fresh record with a null playhead (nothing has
    // been reported yet on this connection) and a zeroed beat counter, so
    // the connection's first beat lands on a K-decimation WRITE beat.
    const seed: ScreenPresenceBeat = {
      lastSeenAt: new Date().toISOString(),
      status: 'online',
      beats: 0,
      playhead: null,
    };
    try {
      await this.redis.hset(
        orgPresenceKey(orgId),
        screenId,
        JSON.stringify(seed),
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to mark screen ' + screenId + ' online in org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw err;
    }
  }

  /**
   * Record an accepted heartbeat in the presence hash (Phase 3.3 remainder).
   * Presence is the authoritative FRESH store: every beat lands here, while
   * the `screens` row is written on the caller's decimated cadence. NEVER
   * throws — a Redis outage degrades to `{ previous: null, persisted: false }`
   * so the heartbeat ack contract survives and callers fail open (write the
   * DB every beat until Redis returns).
   *
   * `playhead` is the RAW `deviceInfo.playhead` value off the wire; it is
   * narrowed here ({@link parsePlayheadSample}) so junk can never enter the
   * store.
   */
  async recordBeat(
    orgId: string,
    screenId: string,
    beat: { at: Date; status: string; playhead: unknown },
  ): Promise<RecordedPresenceBeat> {
    const sample = parsePlayheadSample(beat.playhead);

    let previous: ScreenPresenceBeat | null = null;
    try {
      previous = parsePresenceBeat(
        await this.redis.hget(orgPresenceKey(orgId), screenId),
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to read presence beat for screen ' + screenId + ' in org ' + orgId + ': ' + err.message,
        err.stack,
      );
    }

    const current: ScreenPresenceBeat = {
      lastSeenAt: beat.at.toISOString(),
      status: beat.status,
      beats: (previous?.beats ?? 0) + 1,
      playhead: sample,
    };

    let persisted = false;
    try {
      await this.redis.hset(
        orgPresenceKey(orgId),
        screenId,
        JSON.stringify(current),
      );
      persisted = true;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist presence beat for screen ' + screenId + ' in org ' + orgId + ': ' + err.message,
        err.stack,
      );
    }

    // Contract: differs-from-previous; an absent previous record counts as
    // changed exactly when the beat carries an itemId (first-beat rule) —
    // over-reporting on an unreadable previous is safe (the dashboard
    // refetches), suppressing a real change is not.
    const currentItemId = sample?.itemId ?? null;
    const itemChanged =
      previous === null
        ? currentItemId !== null
        : currentItemId !== (previous.playhead?.itemId ?? null);

    return { current, previous, itemChanged, persisted };
  }

  /**
   * Read a screen's presence beat (now-playing resolver, Redis-first path).
   * Returns null for an absent field or a legacy/unparseable value; THROWS
   * on a Redis error so the caller can distinguish "no record" (authoritative
   * — including its null-playhead tombstone) from "store unavailable" (fail
   * open to the DB fallback).
   */
  async readBeat(
    orgId: string,
    screenId: string,
  ): Promise<ScreenPresenceBeat | null> {
    try {
      return parsePresenceBeat(
        await this.redis.hget(orgPresenceKey(orgId), screenId),
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to read presence beat for screen ' + screenId + ' in org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw err;
    }
  }

  async markOffline(orgId: string, screenId: string): Promise<void> {
    try {
      await this.redis.hdel(orgPresenceKey(orgId), screenId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to mark screen ' + screenId + ' offline in org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw err;
    }
  }

  async listOnlineScreenIds(orgId: string): Promise<string[]> {
    try {
      return await this.redis.hkeys(orgPresenceKey(orgId));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to list online screens for org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw err;
    }
  }

  async countOnline(orgId: string): Promise<number> {
    try {
      return await this.redis.hlen(orgPresenceKey(orgId));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to count online screens for org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw err;
    }
  }
}
