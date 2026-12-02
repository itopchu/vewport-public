import { Inject, Injectable, Logger, Optional, type OnApplicationShutdown } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Redis } from 'ioredis';
import { SoftwareRightsService } from '../../../common/limits/software-rights.service';
import { REDIS_CLIENT } from '../../../redis/redis.constants';
import { CACHE_REDIS_OPERATION_TIMEOUT_MS, createBoundedRedisDuplicate } from '../../../redis/bounded-redis.util';

/**
 * Performance Plan 3.6 — per-screen config-ETag fast path.
 *
 * `GET /v1/player/config` answers a matching `If-None-Match` with 304, but
 * historically still paid the full content-graph resolution just to recompute
 * the ETag — so a post-deploy reconnect storm was N simultaneous full
 * resolutions. This service caches the last FULLY-RESOLVED ETag per screen so
 * the controller can 304 a conditional refetch straight from Redis, with zero
 * graph resolution and zero signing.
 *
 * Correctness contract (the crux): the fast path may return 304 ONLY where the
 * full path would. ETags are content-derived, so that holds iff every trigger
 * that changes a screen's resolved config also invalidates through the SAME
 * funnels that tell players to refetch:
 *
 *  - per-screen: `ScreensGateway.emitContentUpdated` / `emitConfigUpdated`
 *    (the chokepoints every player-facing push runs through) drop the entry
 *    BEFORE emitting; non-pushing screen-field mutations (`ScreensService.
 *    update`, the payload-null arms of the override setters) drop it directly.
 *  - org-wide: alert broadcast/clear/auto-restore and org-settings changes
 *    bump the org config EPOCH (one INCR instead of a per-screen DEL fan-out);
 *    the fast path requires epoch equality between the entry and the live
 *    counter, so a bump invalidates every screen in the org at once.
 *
 * Every method fails OPEN: a Redis error degrades to "no fast path" (the full
 * resolve — today's behavior) on reads, and to a logged warn on writes, where
 * any lost invalidation is bounded by the entry TTL below.
 */

/**
 * Entry TTL: 15 minutes. Bounds the blast radius of any missed invalidation
 * AND sits far below the 6h presign refresh window (config payloads can embed
 * expiring URLs in presign mode — a stale 304 past expiry would 403 the
 * player; 15 minutes makes that impossible), while fully covering a
 * post-deploy reconnect storm, which is a burst of seconds to minutes.
 */
export const CONFIG_ETAG_TTL_SECONDS = 15 * 60;
const MAX_RIGHTS_SNAPSHOT_BYTES = 1024;

/**
 * Per-screen fast-path entry (a JSON {@link PlayerConfigEtagEntry}): the last
 * fully-resolved ETag + the org config epoch it was resolved under.
 */
export function screenConfigEtagKey(screenId: string): string {
  return 'screen:cfgetag:' + screenId;
}

/**
 * Org-wide config epoch counter. INCR-only, no TTL (one small integer per
 * org); an absent key reads as epoch 0. Bumped by org-level config-affecting
 * mutations (alert lifecycle, org settings) via {@link bumpOrgConfigEpoch}.
 */
export function orgConfigEpochKey(orgId: string): string {
  return 'org:cfgepoch:' + orgId;
}

/** JSON shape stored under {@link screenConfigEtagKey}. */
export interface PlayerConfigEtagEntry {
  /** The weak content-identity ETag the last full resolve produced. */
  etag: string;
  /** The org config epoch read BEFORE that resolve began (TOCTOU guard). */
  epoch: number;
  /** Startup rights identity; absent entries belong only to the legacy profile. */
  rightsIdentity?: string;
}

/** Public fields only; undefined disables the fast path on invalid internal input. */
function startupRightsIdentity(rights: SoftwareRightsService | undefined): string | null | undefined {
  if (!rights) return null;
  try {
    const snapshot = rights.getSnapshot();
    if (snapshot.profile === 'legacy') return null;
    if (snapshot.profile !== 'self-deployed') return undefined;
    const serialized = JSON.stringify({
      profile: snapshot.profile, status: snapshot.status, coreVersion: snapshot.coreVersion,
      purchasedVersion: snapshot.purchasedVersion, commercialScreens: snapshot.commercialScreens,
      operationalStorageMb: snapshot.operationalStorageMb,
    });
    if (Buffer.byteLength(serialized, 'utf8') > MAX_RIGHTS_SNAPSHOT_BYTES) return undefined;
    return createHash('sha256').update(serialized, 'utf8').digest('hex');
  } catch { return undefined; }
}

/** Result of {@link PlayerConfigEtagCacheService.read} — one MGET. */
export interface PlayerConfigEtagLookup {
  /** The screen's cached entry, or null (absent / unparseable). */
  entry: PlayerConfigEtagEntry | null;
  /**
   * The org's CURRENT config epoch (absent key = 0), or null when Redis was
   * unreachable — in which case the caller must skip both the fast path AND
   * the post-resolve store (an epoch of unknown provenance could pin a stale
   * entry as fresh).
   */
  epoch: number | null;
}

/**
 * Bump an org's config epoch — the org-wide invalidation channel. Exported as
 * a standalone helper (not only a service method) so modules that already
 * hold a REDIS_CLIENT but do not import ScreensModule (alerts, organizations)
 * can invalidate without new module wiring. Never throws: a failed INCR is
 * logged and bounded by {@link CONFIG_ETAG_TTL_SECONDS} — and a Redis outage
 * that loses the bump also fails the fast path's read, which falls open to
 * the full resolve.
 */
export async function bumpOrgConfigEpoch(
  redis: Redis,
  orgId: string,
  logger: Logger,
): Promise<void> {
  const client = createBoundedRedisDuplicate(redis, 'vewport-config-epoch', true);
  let timer: NodeJS.Timeout | undefined;
  const failure = (): void => {
    const message = 'Config epoch invalidation unavailable; cache age backstop applies';
    logger.error(message, new Error(message).stack);
  };
  client.on('error', failure);
  try {
    await Promise.race([
      (async () => {
        await client.connect();
        if (client.status === 'ready') await client.incr(orgConfigEpochKey(orgId));
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Config epoch deadline exceeded')), CACHE_REDIS_OPERATION_TIMEOUT_MS);
      }),
    ]);
  } catch {
    failure();
  } finally {
    if (timer) clearTimeout(timer);
    client.disconnect();
  }
}

/** Narrow a raw Redis value into a {@link PlayerConfigEtagEntry}, or null. */
function parseEntry(raw: string | null, expectedRightsIdentity: string | null): PlayerConfigEtagEntry | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Junk / truncated write — treated as "no entry"; the next full resolve
    // rewrites the key.
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const etag = record['etag'];
  const epoch = record['epoch'];
  const rightsIdentity = record['rightsIdentity'] === undefined ? null : record['rightsIdentity'];
  if (rightsIdentity !== null && (typeof rightsIdentity !== 'string' || !/^[0-9a-f]{64}$/.test(rightsIdentity))) return null;
  if (rightsIdentity !== expectedRightsIdentity) return null;
  if (typeof etag !== 'string' || etag.length === 0) return null;
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0) return null;
  if (record['version'] !== 1 || typeof record['storedAtMs'] !== 'number' ||
      !Number.isSafeInteger(record['storedAtMs'])) return null;
  const ageMs = Date.now() - record['storedAtMs'];
  if (ageMs < 0 || ageMs >= CONFIG_ETAG_TTL_SECONDS * 1000) return null;
  return { etag, epoch, ...(rightsIdentity === null ? {} : { rightsIdentity }) };
}

/** Absent epoch = 0; malformed authority skips both 304 and the cache store. */
function parseEpoch(raw: string | null): number | null {
  if (raw === null) return 0;
  if (!/^(0|[1-9]\d*)$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Redis facade for the per-screen config-ETag fast path (see the module
 * comment above for the invariant and the invalidation funnels). Dumb by
 * design: the 304 decision itself (If-None-Match comparison, token-mode gate)
 * stays in `PlayerApiController` next to the existing ETag/304 logic.
 */
@Injectable()
export class PlayerConfigEtagCacheService implements OnApplicationShutdown {
  private readonly logger = new Logger(PlayerConfigEtagCacheService.name);
  private readonly redis: Redis;
  private readonly rightsIdentity: string | null | undefined;
  private stopping = false;
  private failureLogged = false;

  constructor(
    @Inject(REDIS_CLIENT) redis: Redis,
    @Optional() @Inject(SoftwareRightsService) softwareRights?: SoftwareRightsService,
  ) {
    this.rightsIdentity = startupRightsIdentity(softwareRights);
    this.redis = createBoundedRedisDuplicate(redis, 'vewport-config-etag');
    this.redis.on('error', () => this.logFailure());
    this.redis.on('ready', () => { this.failureLogged = false; });
  }

  onApplicationShutdown(): void {
    if (this.stopping) return;
    this.stopping = true;
    this.redis.disconnect();
  }

  /**
   * Read the screen's entry and the org's current epoch in ONE MGET. Never
   * throws — a Redis error returns `{ entry: null, epoch: null }` so the
   * caller fails open to the full resolve (and skips the store).
   */
  async read(orgId: string, screenId: string): Promise<PlayerConfigEtagLookup> {
    if (this.rightsIdentity === undefined) return { entry: null, epoch: null };
    const raw = await this.command(() => this.redis.mget(
        screenConfigEtagKey(screenId),
        orgConfigEpochKey(orgId),
    ));
    if (raw === null) return { entry: null, epoch: null };
    const epoch = parseEpoch(raw[1] ?? null);
    return { entry: epoch === null ? null : parseEntry(raw[0] ?? null, this.rightsIdentity), epoch };
  }

  /**
   * Store the freshly-resolved ETag for a screen. `epoch` MUST be the value
   * read BEFORE the resolve began: if an org-wide bump landed mid-resolve,
   * the stored entry is then already stale on arrival (epoch mismatch) and
   * the next conditional request takes the full path. Never throws.
   */
  async store(screenId: string, etag: string, epoch: number): Promise<void> {
    if (!Number.isSafeInteger(epoch) || epoch < 0 || this.rightsIdentity === undefined) return;
    const entry = { etag, epoch, version: 1, storedAtMs: Date.now(),
      ...(this.rightsIdentity === null ? {} : { rightsIdentity: this.rightsIdentity }) };
    await this.command(() => this.redis.set(
        screenConfigEtagKey(screenId),
        JSON.stringify(entry),
        'EX',
        CONFIG_ETAG_TTL_SECONDS,
    ));
  }

  /**
   * Drop a screen's entry (screen-scoped invalidation). Never throws — a
   * failed DEL is logged and bounded by the entry TTL, and callers
   * (gateway emit funnels, ScreensService mutations) must never fail their
   * mutation on cache maintenance.
   */
  async invalidateScreen(screenId: string): Promise<void> {
    await this.command(() => this.redis.del(screenConfigEtagKey(screenId)));
  }

  /** Durable publication relay requires confirmed epoch/DEL acknowledgements. */
  async invalidateForPublication(orgId: string, screenId: string): Promise<void> {
    // An in-flight old resolver may store after DEL. Its captured old epoch
    // must also become stale before the config nudge can be acknowledged.
    const epoch = await this.command(() => this.redis.incr(orgConfigEpochKey(orgId)));
    if (epoch === null || !Number.isSafeInteger(epoch) || epoch < 1) throw new Error('Publication cache epoch acknowledgement is unavailable');
    const deleted = await this.command(() => this.redis.del(screenConfigEtagKey(screenId)));
    if (deleted === null || !Number.isSafeInteger(deleted) || deleted < 0) throw new Error('Publication cache invalidation acknowledgement is unavailable');
  }

  /** Org-wide invalidation on the already-owned bounded connection. */
  async bumpOrgEpoch(orgId: string): Promise<void> {
    await this.command(() => this.redis.incr(orgConfigEpochKey(orgId)));
  }

  private async command<T>(operation: () => Promise<T>): Promise<T | null> {
    if (this.stopping || this.redis.status !== 'ready') return null;
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        operation(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => { this.logFailure(); resolve(null); }, CACHE_REDIS_OPERATION_TIMEOUT_MS);
        }),
      ]);
      return this.stopping ? null : result;
    } catch {
      this.logFailure();
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private logFailure(): void {
    if (this.stopping || this.failureLogged) return;
    this.failureLogged = true;
    const message = 'Config ETag cache unavailable; full config resolution required';
    this.logger.error(message, new Error(message).stack);
  }
}
