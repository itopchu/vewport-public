import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { Brackets, Repository } from 'typeorm';
import { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../../config/app.config';
import { Screen } from '../../screens/entities/screen.entity';
import { LivestreamSnapshotSignalService } from './livestream-snapshot-signal.service';
import {
  LIVESTREAM_SNAPSHOT_INTERVAL_MS,
  LIVESTREAM_SNAPSHOT_LIVE_WINDOW_MS,
  LIVESTREAM_SNAPSHOT_QUEUE,
  LIVESTREAM_SNAPSHOT_RECONCILE_EVERY_TICKS,
  type LivestreamSnapshotJobData,
} from './livestream-snapshot.constants';

/**
 * Phase C — every minute, enqueue a livestream-snapshot job for each
 * screen that:
 *   - Has an emergency_override_url assigned (Phase 7: the screen-level
 *     direct livestream slot, current_livestream_url, was dropped; the only
 *     remaining direct-URL field a screen can carry is the emergency
 *     override, which is rendered through the same full-screen livestream
 *     path. Normal livestreams now play through a playlist/composition and
 *     are captured by the player client-side, not this ffmpeg worker.)
 *   - Has been seen within the last 5 minutes (skip dark screens —
 *     burning ffmpeg cycles on a screen no one is watching is waste)
 *   - Hasn't already had a snapshot committed in the last 60 s
 *     (so we don't double-enqueue if the previous job is still in flight)
 *
 * The job is keyed by `screenId` so BullMQ deduplicates: a second
 * enqueue while the first hasn't drained becomes a no-op.
 */
@Injectable()
export class LivestreamSnapshotScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LivestreamSnapshotScheduler.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Monotonic tick counter driving the reconciliation cadence. */
  private tickCount = 0;

  constructor(
    @InjectQueue(LIVESTREAM_SNAPSHOT_QUEUE)
    private readonly queue: Queue<LivestreamSnapshotJobData>,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    private readonly signal: LivestreamSnapshotSignalService,
    private readonly config: ConfigService<EnvConfig, true>,
    // Constructor params only ever GROW AT THE END — the positional mocks in
    // the unit tests rely on it.
    private readonly sweeps: SweepCoordinatorService,
  ) {}

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21): only processes that own
    // the background schedulers arm the tick — the recorder container boots
    // the same AppModule and must not run a duplicate copy.
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'Livestream-snapshot scheduler not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    // Stagger the first tick so all schedulers across the worker fleet
    // don't fire simultaneously on cold boot.
    const initialDelay = 5_000 + Math.floor(Math.random() * 5_000);
    // Cross-replica dedupe (perf 3.2): only the leader-lock winner runs a
    // given tick; siblings skip silently. Redis down → fail-open (all run).
    this.timer = setInterval(() => {
      void this.sweeps.withLeaderLock(
        'livestream-snapshot',
        LIVESTREAM_SNAPSHOT_INTERVAL_MS,
        () => this.tick(),
      );
    }, LIVESTREAM_SNAPSHOT_INTERVAL_MS);
    setTimeout(
      () =>
        void this.sweeps.withLeaderLock(
          'livestream-snapshot',
          LIVESTREAM_SNAPSHOT_INTERVAL_MS,
          () => this.tick(),
        ),
      initialDelay,
    );
    this.logger.log(
      'Livestream-snapshot scheduler armed (interval=' +
        String(LIVESTREAM_SNAPSHOT_INTERVAL_MS) + 'ms)',
    );
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Exposed for tests + manual triggering. */
  async tick(): Promise<{ enqueued: number }> {
    // Idle gate: the query below is empty fleet-wide unless SOME screen has
    // an emergency override, and the signal key marks exactly that. Skip the
    // Postgres round-trip while the signal is positively absent — but run
    // the real query anyway every RECONCILE_EVERY_TICKS-th tick (self-healing
    // against a lost signal) and on ANY signal-read failure (fail-open).
    this.tickCount += 1;
    const reconcile =
      this.tickCount % LIVESTREAM_SNAPSHOT_RECONCILE_EVERY_TICKS === 0;
    if (!reconcile) {
      const maybeActive = await this.signal.isOverridePossiblyActive();
      if (!maybeActive) {
        return { enqueued: 0 };
      }
    }

    const liveSinceCutoff = new Date(Date.now() - LIVESTREAM_SNAPSHOT_LIVE_WINDOW_MS);
    const staleCutoff = new Date(Date.now() - (LIVESTREAM_SNAPSHOT_INTERVAL_MS - 5_000));

    try {
      const candidates = await this.screenRepo
        .createQueryBuilder('s')
        .where('s.emergencyOverrideUrl IS NOT NULL')
        .andWhere('s.lastSeenAt > :liveSince', { liveSince: liveSinceCutoff })
        .andWhere(
          new Brackets((qb) => {
            qb.where('s.snapshotUpdatedAt IS NULL').orWhere(
              's.snapshotUpdatedAt < :staleCutoff',
              { staleCutoff },
            );
          }),
        )
        .limit(200) // hard ceiling per tick so a backlog never blows out the queue
        .getMany();

      // Keep the activity signal alive for as long as overrides exist, so a
      // reconciliation tick that finds candidates re-arms the fast path even
      // after the original signal was lost. Fire-and-forget by design.
      if (candidates.length > 0) {
        void this.signal.markOverrideActive();
      }

      let enqueued = 0;
      for (const screen of candidates) {
        if (!screen.emergencyOverrideUrl) continue;
        await this.queue.add(
          'snapshot:' + screen.id,
          {
            screenId: screen.id,
            organizationId: screen.organizationId,
            hlsUrl: screen.emergencyOverrideUrl,
          },
          {
            // Per-screen jobId so a still-in-flight job blocks duplicates.
            jobId: 'screen:' + screen.id,
          },
        );
        enqueued += 1;
      }
      if (enqueued > 0) {
        this.logger.log('Enqueued ' + String(enqueued) + ' livestream-snapshot jobs');
      }
      return { enqueued };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('Livestream-snapshot tick failed: ' + err.message);
      return { enqueued: 0 };
    }
  }
}
