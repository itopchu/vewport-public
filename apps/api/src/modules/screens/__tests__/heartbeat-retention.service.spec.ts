import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { Repository } from 'typeorm';
import { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../../config/app.config';
import type { ScreenHeartbeat } from '../entities/screen-heartbeat.entity';
import { HeartbeatRetentionService } from '../services/heartbeat-retention.service';

/**
 * Wrapped-sweep integration of the perf-3.2 leader lock: the heartbeat
 * retention prune is the representative sweep. A REAL
 * {@link SweepCoordinatorService} runs over a mocked Redis so the spec proves
 * the timer → lock → sweep chain end to end:
 *  - leader (SET NX → 'OK')   → the DELETE runs
 *  - non-leader (SET → null)  → the tick is a silent no-op
 *  - Redis error              → fail-open, the DELETE still runs
 */

/** Matches the service's hardcoded 1h cadence. */
const INTERVAL_MS = 3_600_000;

function makeConfig(schedulersEnabled = true): ConfigService<EnvConfig, true> {
  return {
    get: jest.fn((key: string): unknown =>
      key === 'BACKGROUND_SCHEDULERS_ENABLED' ? schedulersEnabled : undefined,
    ),
  } as unknown as ConfigService<EnvConfig, true>;
}

function makeRepo(): { repo: Repository<ScreenHeartbeat>; execute: jest.Mock } {
  const execute = jest.fn().mockResolvedValue({ affected: 3 });
  const qb = {
    delete: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    execute,
  };
  const repo = { createQueryBuilder: jest.fn(() => qb) };
  return { repo: repo as unknown as Repository<ScreenHeartbeat>, execute };
}

function makeCoordinator(outcome: 'OK' | null | Error): {
  sweeps: SweepCoordinatorService;
  set: jest.Mock;
} {
  const set =
    outcome instanceof Error
      ? jest.fn().mockRejectedValue(outcome)
      : jest.fn().mockResolvedValue(outcome);
  const sweeps = new SweepCoordinatorService({ set } as unknown as Redis);
  return { sweeps, set };
}

/** Fire one interval tick and drain the lock → sweep promise chain. */
async function advanceOneTick(): Promise<void> {
  await jest.advanceTimersByTimeAsync(INTERVAL_MS);
  // Drain the microtask chain left by the timer callback's fire-and-forget
  // withLeaderLock(...) → sweep() promise.
  await Promise.resolve();
  await Promise.resolve();
}

describe('HeartbeatRetentionService × SweepCoordinatorService (perf 3.2)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('runs the prune when this replica wins the leader lock', async () => {
    jest.useFakeTimers();
    const { repo, execute } = makeRepo();
    const { sweeps, set } = makeCoordinator('OK');
    const svc = new HeartbeatRetentionService(repo, makeConfig(), sweeps);

    svc.onModuleInit();
    await advanceOneTick();

    // 1h cadence is above the 10-minute cap, so the TTL is clamped.
    expect(set).toHaveBeenCalledWith(
      'sweep:lock:heartbeat-retention',
      expect.any(String),
      'PX',
      600_000,
      'NX',
    );
    expect(execute).toHaveBeenCalledTimes(1);

    await svc.onApplicationShutdown();
  });

  it('skips the prune entirely when another replica holds the lock', async () => {
    jest.useFakeTimers();
    const { repo, execute } = makeRepo();
    const { sweeps, set } = makeCoordinator(null);
    const svc = new HeartbeatRetentionService(repo, makeConfig(), sweeps);

    svc.onModuleInit();
    await advanceOneTick();

    expect(set).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();

    await svc.onApplicationShutdown();
  });

  it('fail-open: a Redis error still runs the prune (pre-3.2 behavior)', async () => {
    jest.useFakeTimers();
    const { repo, execute } = makeRepo();
    const { sweeps } = makeCoordinator(new Error('ECONNREFUSED'));
    const svc = new HeartbeatRetentionService(repo, makeConfig(), sweeps);

    svc.onModuleInit();
    await advanceOneTick();

    expect(execute).toHaveBeenCalledTimes(1);

    await svc.onApplicationShutdown();
  });

  it('never arms the timer when BACKGROUND_SCHEDULERS_ENABLED=false', async () => {
    jest.useFakeTimers();
    const { repo, execute } = makeRepo();
    const { sweeps, set } = makeCoordinator('OK');
    const svc = new HeartbeatRetentionService(repo, makeConfig(false), sweeps);

    svc.onModuleInit();
    await advanceOneTick();

    expect(set).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();

    await svc.onApplicationShutdown();
  });
});
