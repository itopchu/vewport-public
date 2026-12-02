import { Inject, Injectable, Logger, Optional, type OnApplicationShutdown } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { Redis } from 'ioredis';
import { OrgPlan, OrgRole, SystemRole } from '@vewport/shared-types';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import { CACHE_REDIS_OPERATION_TIMEOUT_MS, createBoundedRedisDuplicate } from '../../redis/bounded-redis.util';

/**
 * Performance Plan — per-request auth-pair caching (SECURITY.md I-32).
 *
 * Every authenticated dashboard request pays two Postgres round-trips before
 * any handler runs: `JwtStrategy.validate` re-loads the user row (deletedAt /
 * disabledAt / tokenVersion — I-6) and `TenantGuard` re-resolves the org
 * membership + org row (role / isActive / suspendedAt / free-expiry — I-1,
 * I-5). This service caches BOTH lookups in Redis with a HARD 30-second TTL,
 * turning the steady-state guard cost into one Redis GET each.
 *
 * Correctness contract (the crux — see SECURITY.md I-32):
 *  - A cached value must produce EXACTLY the accept/reject decision the DB
 *    read would, except that a revocation-relevant WRITE (token-version bump,
 *    ban, soft-delete, role change, member removal, org suspension) may take
 *    up to {@link AUTH_PAIR_CACHE_TTL_SECONDS} to become visible. The owner
 *    accepted this ≤30s bound explicitly (2026-07-22); every COMMON
 *    revocation path additionally issues a best-effort DEL below, so in
 *    practice revocation is near-immediate and the TTL is the backstop for a
 *    missed site.
 *  - Token-version comparison itself is NOT relaxed: JwtStrategy still
 *    compares the JWT's claim against the (possibly ≤30s-stale) cached
 *    `tokenVersion` and rejects on mismatch.
 *  - NEGATIVE results are never cached: a missing user or absent/inactive
 *    membership always falls through to the DB, so granting access (new
 *    member, reactivation) is never delayed by this cache.
 *  - FAIL OPEN TO THE DB: any Redis error (or an unbound client) degrades to
 *    the uncached lookup — the cache can never lock a user out, and it can
 *    never admit a request that skipped validation. An owned bounded connection
 *    drops offline work instead of replaying it. Reads are additionally raced
 *    against {@link AUTH_PAIR_REDIS_READ_TIMEOUT_MS}; timestamped snapshots
 *    reject delayed execution even when Redis starts its SETEX TTL late.
 *  - The cached values carry NO credential material (no hashes, no token
 *    digests) — the same rule as `UserAuthState`.
 */

/**
 * HARD staleness bound for both cache entries, in seconds. This is a security
 * parameter, not a tuning knob: the owner-accepted revocation-visibility lag
 * is ≤30s, so this constant is deliberately NOT env-configurable. Lowering it
 * is safe; raising it requires a new owner decision + SECURITY.md I-32 update.
 */
export const AUTH_PAIR_CACHE_TTL_SECONDS = 30;

/**
 * Upper bound on how long an auth-path request will wait for a Redis read
 * before falling open to the DB. Protects availability when Redis is wedged
 * All cache commands use the same native command/socket/connect deadline.
 * Writes remain fire-and-forget, with no offline buffering or reconnect replay.
 */
export const AUTH_PAIR_REDIS_READ_TIMEOUT_MS = CACHE_REDIS_OPERATION_TIMEOUT_MS;

const KEY_PREFIX = 'vewport:authpair:';
const CACHE_ENVELOPE_VERSION = 1;

/** SETEX starts at server execution; a delayed write must not renew old authority. */
function freshSnapshotValue(raw: string | null): string | null {
  if (!raw) return null;
  let envelope: unknown;
  try {
    envelope = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(envelope) || envelope.version !== CACHE_ENVELOPE_VERSION ||
      typeof envelope.cachedAtMs !== 'number' || !Number.isSafeInteger(envelope.cachedAtMs) ||
      typeof envelope.value !== 'string') return null;
  const ageMs = Date.now() - envelope.cachedAtMs;
  if (ageMs < 0 || ageMs >= AUTH_PAIR_CACHE_TTL_SECONDS * 1000) return null;
  // Legacy/unframed entries deliberately miss during a rolling transition.
  return envelope.value;
}

/** User-only entry — the JwtStrategy half of the pair. */
export function authPairUserKey(userId: string): string {
  return KEY_PREFIX + userId;
}

/** Pair entry — the TenantGuard membership+org half. */
export function authPairKey(userId: string, orgId: string): string {
  return KEY_PREFIX + userId + ':' + orgId;
}

/**
 * The minimal slice of the user row `JwtStrategy.validate` consumes. Dates are
 * ISO strings (JSON round-trip); the strategy only truth-tests the tombstones.
 * Deliberately NO credential material.
 */
export interface AuthUserSnapshot {
  id: string;
  email: string;
  systemRole: SystemRole;
  mustSetPassword: boolean;
  /**
   * Mailbox proof (ADR 196): TenantGuard refuses tenant-scoped mutations while
   * false, so this is a cached privilege-bearing field like `mustSetPassword` —
   * every write site that flips it must `invalidateUser` so the gate lifts on
   * the NEXT request, not up to a TTL later.
   */
  emailVerified: boolean;
  /** ISO timestamp when the account is tombstoned (deleted), else null. */
  deletedAt: string | null;
  /** ISO timestamp when the account is platform-banned, else null. */
  disabledAt: string | null;
  tokenVersion: number;
}

/**
 * The minimal slice of the ACTIVE membership row + its org that `TenantGuard`
 * consumes. Only active memberships are ever stored — an inactive/absent
 * membership is a DB-authoritative deny, never a cache entry.
 */
export interface AuthPairSnapshot {
  membership: {
    id: string;
    userId: string;
    organizationId: string;
    role: OrgRole;
  };
  organization: {
    id: string;
    plan: OrgPlan;
    /** ISO timestamp while platform-suspended, else null. */
    suspendedAt: string | null;
    /** ISO timestamp of the explicit free-period end, else null. */
    freeExpiresAt: string | null;
    /** ISO creation timestamp — the free-expiry derivation fallback. */
    createdAt: string;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isIsoOrNull(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0);
}

function isEnumValue<T extends Record<string, string>>(
  enumObject: T,
  value: unknown,
): value is T[keyof T] {
  return (
    typeof value === 'string' &&
    (Object.values(enumObject) as string[]).includes(value)
  );
}

/** Narrow a raw Redis value into an {@link AuthUserSnapshot}, or null. */
function parseUserSnapshot(raw: string | null): AuthUserSnapshot | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { id, email, systemRole, mustSetPassword, emailVerified, deletedAt, disabledAt, tokenVersion } = parsed;
  if (typeof id !== 'string' || id.length === 0) return null;
  if (typeof email !== 'string') return null;
  if (!isEnumValue(SystemRole, systemRole)) return null;
  if (typeof mustSetPassword !== 'boolean') return null;
  // Pre-ADR-196 snapshots lack the field — rejecting them forces a one-time
  // DB re-read + rewrite instead of guessing a privilege-bearing value.
  if (typeof emailVerified !== 'boolean') return null;
  if (!isIsoOrNull(deletedAt) || !isIsoOrNull(disabledAt)) return null;
  if (typeof tokenVersion !== 'number' || !Number.isFinite(tokenVersion)) return null;
  return { id, email, systemRole, mustSetPassword, emailVerified, deletedAt, disabledAt, tokenVersion };
}

/** Narrow a raw Redis value into an {@link AuthPairSnapshot}, or null. */
function parsePairSnapshot(raw: string | null): AuthPairSnapshot | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const membership = parsed.membership;
  const organization = parsed.organization;
  if (!isRecord(membership) || !isRecord(organization)) return null;
  const { id, userId, organizationId, role } = membership;
  if (typeof id !== 'string' || id.length === 0) return null;
  if (typeof userId !== 'string' || userId.length === 0) return null;
  if (typeof organizationId !== 'string' || organizationId.length === 0) return null;
  if (!isEnumValue(OrgRole, role)) return null;
  const orgId = organization.id;
  const { plan, suspendedAt, freeExpiresAt, createdAt } = organization;
  if (typeof orgId !== 'string' || orgId.length === 0) return null;
  if (!isEnumValue(OrgPlan, plan)) return null;
  if (!isIsoOrNull(suspendedAt) || !isIsoOrNull(freeExpiresAt)) return null;
  if (typeof createdAt !== 'string' || createdAt.length === 0) return null;
  return {
    membership: { id, userId, organizationId, role },
    organization: { id: orgId, plan, suspendedAt, freeExpiresAt, createdAt },
  };
}

/**
 * Redis facade for the auth-pair cache. Dumb by design (mirrors
 * `PlayerConfigEtagCacheService`): the accept/reject decisions stay in
 * `JwtStrategy` / `TenantGuard`; this service only stores, retrieves, and
 * drops the snapshots those decisions read. Every method is total — reads
 * return null on any failure (caller falls open to the DB), writes and
 * invalidations log-and-continue so cache maintenance can never fail a
 * mutation or a request.
 */
@Injectable()
export class AuthPairCacheService implements OnApplicationShutdown {
  private readonly logger = new Logger(AuthPairCacheService.name);
  private readonly redis?: Redis;
  private stopping = false;
  private connectionFailureLogged = false;

  constructor(
    // `@Optional()` so unit TestingModules without the (globally-provided)
    // Redis client still construct; always bound in the running app.
    @Optional()
    @Inject(REDIS_CLIENT)
    redis?: Redis,
  ) {
    // Shared Redis/BullMQ retains its connection policy. Cache commands must
    // neither wait in its offline queue nor replay stale writes on reconnect.
    this.redis = redis ? createBoundedRedisDuplicate(redis, 'vewport-auth-pair') : undefined;
    this.redis?.on('error', () => this.logFailure());
    this.redis?.on('ready', () => { this.connectionFailureLogged = false; });
  }

  onApplicationShutdown(): void {
    if (this.stopping) return;
    this.stopping = true;
    // QUIT could queue behind an unresponsive peer. Close only this owned socket.
    this.redis?.disconnect();
  }

  /** Cached user half, or null (miss / unparseable / Redis error / timeout). */
  async getUser(userId: string): Promise<AuthUserSnapshot | null> {
    return parseUserSnapshot(await this.readKey(authPairUserKey(userId)));
  }

  /** Store the user half (fire-and-forget, TTL-bounded). */
  setUser(userId: string, snapshot: AuthUserSnapshot): void {
    this.writeKey(authPairUserKey(userId), JSON.stringify(snapshot));
  }

  /** Cached pair half, or null (miss / unparseable / Redis error / timeout). */
  async getPair(userId: string, orgId: string): Promise<AuthPairSnapshot | null> {
    return parsePairSnapshot(await this.readKey(authPairKey(userId, orgId)));
  }

  /** Store the pair half (fire-and-forget, TTL-bounded). */
  setPair(userId: string, orgId: string, snapshot: AuthPairSnapshot): void {
    this.writeKey(authPairKey(userId, orgId), JSON.stringify(snapshot));
  }

  /**
   * Drop the user half — call from every site that bumps `tokenVersion`,
   * bans/unbans, or soft-deletes a user. Fire-and-forget; the TTL is the
   * backstop for a lost DEL.
   */
  invalidateUser(userId: string): void {
    this.deleteKeys([authPairUserKey(userId)]);
  }

  /**
   * Drop one pair — call from every site that changes a membership's role or
   * deactivates/reactivates it. Fire-and-forget; TTL is the backstop.
   */
  invalidatePair(userId: string, orgId: string): void {
    this.deleteKeys([authPairKey(userId, orgId)]);
  }

  /**
   * Drop EVERY pair entry of one org — the org-suspension (and un-suspension)
   * channel, where the writer knows the org but not the member set. SCAN-based
   * (`vewport:authpair:*:<orgId>`). NOTE: Redis SCAN MATCH filters output only
   * — each call still cursors over the whole shared keyspace (COUNT 500 bounds
   * per-call work, the incremental cursor keeps it non-blocking). Suspensions
   * are rare admin actions. Stop scheduling work after the existing 250ms
   * budget; an unfinished walk retains the snapshot-age/TTL backstop.
   * User-only keys (`vewport:authpair:<userId>`) cannot match: user ids are
   * UUIDs and contain no `:`. Callers `void` this — it must never block the
   * mutation.
   */
  async invalidateOrg(orgId: string): Promise<void> {
    if (!this.redis || this.stopping || this.redis.status !== 'ready') return;
    const deadline = performance.now() + AUTH_PAIR_REDIS_READ_TIMEOUT_MS;
    try {
      let cursor = '0';
      do {
        const [next, keys] = await this.redis.scan(
          cursor,
          'MATCH',
          KEY_PREFIX + '*:' + orgId,
          'COUNT',
          500,
        );
        if (this.stopping) return;
        if (performance.now() >= deadline) { this.logFailure(); return; }
        cursor = next;
        if (keys.length > 0) {
          await this.redis.del(...keys);
        }
      } while (cursor !== '0' && !this.stopping && performance.now() < deadline);
      if (cursor !== '0' && !this.stopping) this.logFailure();
    } catch {
      this.logFailure();
    }
  }

  /**
   * GET with a hard timeout. Never throws: error, timeout, and unbound client
   * all read as "miss" so the caller falls open to the DB.
   */
  private async readKey(key: string): Promise<string | null> {
    if (!this.redis || this.stopping || this.redis.status !== 'ready') return null;
    let timer: NodeJS.Timeout | undefined;
    try {
      const value = await Promise.race([
        this.redis.get(key).catch(() => {
          this.logFailure();
          return null;
        }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), AUTH_PAIR_REDIS_READ_TIMEOUT_MS);
        }),
      ]);
      return this.stopping ? null : freshSnapshotValue(value);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** SETEX, fire-and-forget. A lost write only costs the next request a DB hit. */
  private writeKey(key: string, json: string): void {
    if (!this.redis || this.stopping || this.redis.status !== 'ready') return;
    const envelope = JSON.stringify({ version: CACHE_ENVELOPE_VERSION, cachedAtMs: Date.now(), value: json });
    void this.redis
      .setex(key, AUTH_PAIR_CACHE_TTL_SECONDS, envelope)
      .catch(() => this.logFailure());
  }

  /** DEL, fire-and-forget. A lost DEL is bounded by the 30s TTL. */
  private deleteKeys(keys: string[]): void {
    if (!this.redis || this.stopping || this.redis.status !== 'ready' || keys.length === 0) return;
    void this.redis.del(...keys).catch(() => this.logFailure());
  }

  private logFailure(): void {
    if (this.stopping || this.connectionFailureLogged) return;
    this.connectionFailureLogged = true;
    // Provider errors can contain connection details. Log a private stack once
    // per outage; never echo a peer-controlled Redis error or cache payload.
    const message = 'Auth-pair cache unavailable; database validation and snapshot-age backstop apply';
    this.logger.error(message, new Error(message).stack);
  }
}
