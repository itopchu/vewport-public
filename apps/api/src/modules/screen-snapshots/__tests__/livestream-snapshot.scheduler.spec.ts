import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import type { Repository } from 'typeorm';
import type { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../../config/app.config';
import { LivestreamSnapshotScheduler } from '../workers/livestream-snapshot.scheduler';
import type { LivestreamSnapshotSignalService } from '../workers/livestream-snapshot-signal.service';
import type { Screen } from '../../screens/entities/screen.entity';
import {
  LIVESTREAM_SNAPSHOT_INTERVAL_MS,
  LIVESTREAM_SNAPSHOT_RECONCILE_EVERY_TICKS,
} from '../workers/livestream-snapshot.constants';

interface QbStub {
  where: jest.Mock;
  andWhere: jest.Mock;
  limit: jest.Mock;
  getMany: jest.Mock;
}

interface SignalStub {
  isOverridePossiblyActive: jest.Mock<Promise<boolean>, []>;
  markOverrideActive: jest.Mock<Promise<void>, []>;
}

function makeSignal(active = true): SignalStub {
  return {
    isOverridePossiblyActive: jest.fn().mockResolvedValue(active),
    markOverrideActive: jest.fn().mockResolvedValue(undefined),
  };
}

function makeConfig(schedulersEnabled = true): ConfigService<EnvConfig, true> {
  return {
    get: jest.fn((key: string): unknown =>
      key === 'BACKGROUND_SCHEDULERS_ENABLED' ? schedulersEnabled : undefined,
    ),
  } as unknown as ConfigService<EnvConfig, true>;
}

/** Sweep-coordinator stub: always leader (specs drive `tick()` directly). */
function makeSweeps(): SweepCoordinatorService {
  return {
    tryAcquire: jest.fn(async () => true),
    withLeaderLock: jest.fn(
      async (_name: string, _intervalMs: number, run: () => Promise<unknown>) => {
        await run();
      },
    ),
  } as unknown as SweepCoordinatorService;
}

function buildHarness(
  screens: Screen[],
  signal: SignalStub = makeSignal(),
  schedulersEnabled = true,
) {
  const qb: QbStub = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(screens),
  };
  const repo: Partial<Repository<Screen>> = {
    createQueryBuilder: jest.fn().mockReturnValue(qb),
  };
  const queue: Partial<Queue> = {
    add: jest.fn().mockResolvedValue({ id: 'job-1' }),
  };
  const scheduler = new LivestreamSnapshotScheduler(
    queue as Queue,
    repo as Repository<Screen>,
    signal as unknown as LivestreamSnapshotSignalService,
    makeConfig(schedulersEnabled),
    makeSweeps(),
  );
  return { scheduler, queue, repo, qb, signal };
}

function makeScreen(overrides: Partial<Screen> = {}): Screen {
  // Phase 7: the snapshot worker captures the emergency-override URL (the
  // only remaining direct full-screen URL on a screen — current_livestream_url
  // was dropped).
  return {
    id: 'scr-' + Math.random().toString(36).slice(2, 8),
    organizationId: 'org-1',
    emergencyOverrideUrl: 'https://stream.example/master.m3u8',
    lastSeenAt: new Date(),
    ...overrides,
  } as Screen;
}

describe('LivestreamSnapshotScheduler.tick', () => {
  it('enqueues one job per live screen with a livestream URL', async () => {
    const { scheduler, queue } = buildHarness([
      makeScreen({ id: 'a' }),
      makeScreen({ id: 'b' }),
      makeScreen({ id: 'c' }),
    ]);
    const result = await scheduler.tick();
    expect(result.enqueued).toBe(3);
    expect(queue.add).toHaveBeenCalledTimes(3);
  });

  it('uses a per-screen jobId so duplicate enqueues collapse in BullMQ', async () => {
    const { scheduler, queue } = buildHarness([makeScreen({ id: 'a' })]);
    await scheduler.tick();
    const call = (queue.add as jest.Mock).mock.calls[0];
    const [, , options] = call;
    expect(options.jobId).toBe('screen:a');
  });

  it('skips screens whose livestream URL was cleared between the query and enqueue', async () => {
    const { scheduler, queue } = buildHarness([
      makeScreen({ id: 'a' }),
      makeScreen({ id: 'b', emergencyOverrideUrl: null }),
      makeScreen({ id: 'c' }),
    ]);
    const result = await scheduler.tick();
    expect(result.enqueued).toBe(2);
    expect(queue.add).toHaveBeenCalledTimes(2);
  });

  it('returns { enqueued: 0 } and logs (doesn\'t throw) when the DB query fails', async () => {
    const { scheduler, qb, queue } = buildHarness([]);
    qb.getMany.mockRejectedValueOnce(new Error('connection lost'));
    const result = await scheduler.tick();
    expect(result.enqueued).toBe(0);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('applies the live-window + staleness filters via WHERE clauses', async () => {
    const { scheduler, qb } = buildHarness([]);
    await scheduler.tick();
    // Tick must have applied at least 3 WHERE clauses (URL, live-window,
    // staleness). The actual SQL is asserted at the integration level;
    // here we only verify the QB was built.
    expect(qb.where).toHaveBeenCalledTimes(1);
    expect(qb.andWhere).toHaveBeenCalledTimes(2);
    expect(qb.limit).toHaveBeenCalled();
  });
});

describe('LivestreamSnapshotScheduler — emergency-override signal gate', () => {
  it('skips the Postgres query entirely while the signal is positively absent', async () => {
    const signal = makeSignal(false);
    const { scheduler, repo, queue } = buildHarness([makeScreen()], signal);

    const result = await scheduler.tick();

    expect(result.enqueued).toBe(0);
    expect(repo.createQueryBuilder).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(signal.isOverridePossiblyActive).toHaveBeenCalledTimes(1);
  });

  it('resumes querying as soon as the signal reports active (≤ one tick latency)', async () => {
    const signal = makeSignal(false);
    const { scheduler, repo, queue } = buildHarness(
      [makeScreen({ id: 'a' })],
      signal,
    );

    await scheduler.tick(); // signal absent → skipped
    signal.isOverridePossiblyActive.mockResolvedValue(true); // override set
    const result = await scheduler.tick();

    expect(result.enqueued).toBe(1);
    expect(repo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('still runs the real query on every reconciliation tick even with the signal absent', async () => {
    const signal = makeSignal(false);
    const { scheduler, repo } = buildHarness([], signal);

    for (let i = 0; i < LIVESTREAM_SNAPSHOT_RECONCILE_EVERY_TICKS; i += 1) {
      await scheduler.tick();
    }

    // Ticks 1..N-1 skipped; tick N (the reconciliation tick) queried and
    // did NOT consult the signal at all.
    expect(repo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(signal.isOverridePossiblyActive).toHaveBeenCalledTimes(
      LIVESTREAM_SNAPSHOT_RECONCILE_EVERY_TICKS - 1,
    );
  });

  it('re-asserts the signal when the query finds override candidates', async () => {
    const signal = makeSignal(true);
    const { scheduler } = buildHarness([makeScreen({ id: 'a' })], signal);

    await scheduler.tick();

    expect(signal.markOverrideActive).toHaveBeenCalledTimes(1);
  });

  it('does not touch the signal when the query comes back empty', async () => {
    const signal = makeSignal(true);
    const { scheduler } = buildHarness([], signal);

    await scheduler.tick();

    expect(signal.markOverrideActive).not.toHaveBeenCalled();
  });
});

describe('LivestreamSnapshotScheduler — role gating', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('does not arm any timer (no query ever runs) when BACKGROUND_SCHEDULERS_ENABLED=false', () => {
    jest.useFakeTimers();
    const { scheduler, repo } = buildHarness(
      [makeScreen()],
      makeSignal(true),
      false,
    );

    scheduler.onModuleInit();
    jest.advanceTimersByTime(5 * LIVESTREAM_SNAPSHOT_INTERVAL_MS);

    expect(repo.createQueryBuilder).not.toHaveBeenCalled();
    // Idempotent teardown must not throw with nothing armed.
    scheduler.onModuleDestroy();
  });
});

describe('LivestreamSnapshotScheduler interval', () => {
  it('exposes the interval constant matching the player capture cadence', () => {
    expect(LIVESTREAM_SNAPSHOT_INTERVAL_MS).toBe(60_000);
  });
});
