import 'reflect-metadata';
import type Redis from 'ioredis';
import { SweepCoordinatorService } from '../sweep-coordinator.service';

/**
 * Unit tests for the cross-replica sweep leader lock (perf 3.2).
 *
 * Contract under test:
 *  - lock won (`SET … NX PX` → 'OK')       → tryAcquire true / body runs
 *  - lock held elsewhere (SET → null)       → tryAcquire false / body skipped
 *  - Redis error                            → FAIL-OPEN: true / body runs
 *  - TTL = min(sweepIntervalMs, 10 minutes)
 */

interface RedisSetStub {
  set: jest.Mock;
}

function makeRedis(outcome: 'OK' | null | Error): {
  redis: Redis;
  set: jest.Mock;
} {
  const set =
    outcome instanceof Error
      ? jest.fn().mockRejectedValue(outcome)
      : jest.fn().mockResolvedValue(outcome);
  const stub: RedisSetStub = { set };
  return { redis: stub as unknown as Redis, set };
}

describe('SweepCoordinatorService.tryAcquire', () => {
  it('returns true and uses the sweep-namespaced key when the SET NX wins', async () => {
    const { redis, set } = makeRedis('OK');
    const svc = new SweepCoordinatorService(redis);

    await expect(svc.tryAcquire('offline-grace', 30_000)).resolves.toBe(true);

    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(
      'sweep:lock:offline-grace',
      expect.any(String),
      'PX',
      30_000,
      'NX',
    );
  });

  it('clamps the TTL of long-interval sweeps to 10 minutes', async () => {
    const { redis, set } = makeRedis('OK');
    const svc = new SweepCoordinatorService(redis);

    // Daily sweep: a dead leader must never park it for 24h.
    await svc.tryAcquire('organization-retention', 24 * 60 * 60 * 1000);

    expect(set).toHaveBeenCalledWith(
      'sweep:lock:organization-retention',
      expect.any(String),
      'PX',
      600_000,
      'NX',
    );
  });

  it('returns false when another replica holds the lock (SET NX → null)', async () => {
    const { redis } = makeRedis(null);
    const svc = new SweepCoordinatorService(redis);

    await expect(svc.tryAcquire('blob-gc', 3_600_000)).resolves.toBe(false);
  });

  it('fails OPEN on a Redis error (single-instance behavior preserved)', async () => {
    const { redis } = makeRedis(new Error('ECONNREFUSED'));
    const svc = new SweepCoordinatorService(redis);

    await expect(svc.tryAcquire('blob-gc', 3_600_000)).resolves.toBe(true);
  });
});

describe('SweepCoordinatorService.withLeaderLock', () => {
  it('runs the body when this replica wins the lock', async () => {
    const { redis } = makeRedis('OK');
    const svc = new SweepCoordinatorService(redis);
    const run = jest.fn().mockResolvedValue(undefined);

    await svc.withLeaderLock('billing-grace', 3_600_000, run);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('skips the body when another replica holds the lock', async () => {
    const { redis } = makeRedis(null);
    const svc = new SweepCoordinatorService(redis);
    const run = jest.fn().mockResolvedValue(undefined);

    await svc.withLeaderLock('billing-grace', 3_600_000, run);

    expect(run).not.toHaveBeenCalled();
  });

  it('runs the body on a Redis error (fail-open)', async () => {
    const { redis } = makeRedis(new Error('read ETIMEDOUT'));
    const svc = new SweepCoordinatorService(redis);
    const run = jest.fn().mockResolvedValue(undefined);

    await svc.withLeaderLock('billing-grace', 3_600_000, run);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('propagates a rejection from the body to the caller unchanged', async () => {
    const { redis } = makeRedis('OK');
    const svc = new SweepCoordinatorService(redis);

    await expect(
      svc.withLeaderLock('billing-grace', 3_600_000, () =>
        Promise.reject(new Error('sweep exploded')),
      ),
    ).rejects.toThrow('sweep exploded');
  });
});
