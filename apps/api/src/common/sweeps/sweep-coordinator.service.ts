import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { REDIS_CLIENT } from '../../redis/redis.constants';

/** Redis key namespace for the per-sweep leader locks. */
const LOCK_KEY_PREFIX = 'sweep:lock:';

/**
 * Hard ceiling on any sweep's lock TTL — the effective TTL is
 * `min(sweepIntervalMs, MAX_LOCK_TTL_MS)`. Rationale: every wrapped sweep is
 * idempotent, so an EARLY re-run by another replica is harmless — but a lock
 * whose TTL matched a long interval (hourly / daily sweeps) would let a dead
 * leader park that sweep fleet-wide for the whole interval. Capping at 10
 * minutes bounds the dead-leader outage to ≤10min while still deduplicating
 * the common case: every live replica ticks within the same interval window,
 * and only the first SET wins it.
 */
const MAX_LOCK_TTL_MS = 10 * 60 * 1000;

/**
 * Cross-replica leader lock for periodic DB sweeps (perf Phase 3.2).
 *
 * Every api-shaped replica boots the same AppModule and therefore arms the
 * same `setInterval` sweeps (offline-grace, retention prunes, blob GC, …).
 * The sweeps are idempotent, so duplication is *correct* but wasteful — N
 * replicas mean N identical Postgres scans per interval. Each sweep's timer
 * callback now runs through this coordinator: one short-lived Redis
 * `SET sweep:lock:<name> <replicaId> NX PX <ttl>` per tick, and only the
 * winning replica executes the sweep body.
 *
 * Extracted from the pattern proven in `VideoWallTickerService` (which keeps
 * its own per-second tick lock — different cadence, different key):
 *  - FAIL-OPEN: any Redis error → log warn and report "acquired", preserving
 *    today's single-instance behavior even with Redis down (idempotency is
 *    the safety net, exactly as before this coordinator existed).
 *  - Non-leader tick → skip silently (debug-level log at most).
 *  - The lock is never released early; it simply expires. A sweep that
 *    outruns its TTL may overlap a sibling's next tick — harmless, see above.
 *
 * Whether a sweep's timer arms AT ALL stays governed by
 * `BACKGROUND_SCHEDULERS_ENABLED` in each service — this class only
 * deduplicates the replicas on which the timers ARE armed.
 */
@Injectable()
export class SweepCoordinatorService {
  private readonly logger = new Logger(SweepCoordinatorService.name);
  /** Per-process identity for the leader lock (mirrors VideoWallTickerService). */
  private readonly replicaId = randomUUID();

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /**
   * Try to win this tick's leader lock for `sweepName`. Returns true when
   * this replica should run the sweep body (won the lock, or Redis failed —
   * fail-open). `sweepIntervalMs` is the sweep's own cadence; the lock TTL
   * derived from it is clamped to {@link MAX_LOCK_TTL_MS}.
   */
  async tryAcquire(sweepName: string, sweepIntervalMs: number): Promise<boolean> {
    const ttlMs = Math.max(
      1,
      Math.min(Math.floor(sweepIntervalMs), MAX_LOCK_TTL_MS),
    );
    try {
      const result = await this.redis.set(
        LOCK_KEY_PREFIX + sweepName,
        this.replicaId,
        'PX',
        ttlMs,
        'NX',
      );
      if (result !== 'OK') {
        // Non-leader tick: a sibling replica owns this window. Silent by
        // design — this is the normal steady state for N-1 replicas.
        this.logger.debug(
          'Sweep "' + sweepName + '" skipped — another replica holds the lock',
        );
        return false;
      }
      return true;
    } catch (error: unknown) {
      // FAIL-OPEN: with Redis down every replica runs the sweep, which is
      // exactly the (idempotent) pre-coordinator behavior.
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Sweep "' +
          sweepName +
          '" leader lock unavailable, running unconditionally: ' +
          err.message,
      );
      return true;
    }
  }

  /**
   * Convenience wrapper for timer callbacks: run `run` only when this replica
   * wins the tick's leader lock. Never throws from the lock step itself
   * ({@link tryAcquire} fails open); a rejection from `run` propagates to the
   * caller's existing catch handler unchanged.
   */
  async withLeaderLock(
    sweepName: string,
    sweepIntervalMs: number,
    run: () => Promise<unknown>,
  ): Promise<void> {
    if (!(await this.tryAcquire(sweepName, sweepIntervalMs))) {
      return;
    }
    await run();
  }
}
