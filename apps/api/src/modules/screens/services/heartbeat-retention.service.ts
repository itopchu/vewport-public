import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../../config/app.config';
import { ScreenHeartbeat } from '../entities/screen-heartbeat.entity';

/**
 * Periodic prune of the `screen_heartbeats` trail to a 7-day window
 * (Session 6.2 Decision #88).
 *
 * Mirrors `OfflineGraceService` exactly:
 *   - `setInterval` scheduled in `onModuleInit`, cleared in
 *     `onApplicationShutdown` — no Bull queue is in flight for this API yet,
 *     and the prune is idempotent so every instance running the sweep in
 *     parallel just re-hits rows that would have been deleted anyway.
 *   - A single `DELETE … WHERE received_at < :cutoff` covers the window —
 *     the composite index `(screen_id, received_at DESC)` is not ideal for
 *     a time-only scan but the expected row count per hour (one heartbeat
 *     every 30s × N screens × 1 hour) is small enough that a seq scan is fine.
 *
 * Retention is 7 days (matches the 7d uptime window). Interval is 1 hour so
 * the steady-state row count hovers around (30s × retention).
 */
@Injectable()
export class HeartbeatRetentionService
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(HeartbeatRetentionService.name);
  private sweeper: NodeJS.Timeout | null = null;
  private readonly intervalMs = 3_600_000;
  private readonly retentionDays = 7;
  private running = false;

  constructor(
    @InjectRepository(ScreenHeartbeat)
    private readonly heartbeatRepo: Repository<ScreenHeartbeat>,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly sweeps: SweepCoordinatorService,
  ) {}

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21).
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'Heartbeat retention sweep not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    this.sweeper = setInterval(() => {
      // Cross-replica dedupe (perf 3.2): only the leader-lock winner runs
      // this prune; siblings skip silently. Redis down → fail-open (all run).
      void this.sweeps.withLeaderLock('heartbeat-retention', this.intervalMs, () =>
        this.sweep(),
      );
    }, this.intervalMs);
    this.sweeper.unref?.();
    this.logger.log(
      'Heartbeat retention sweep armed (interval=' +
        String(this.intervalMs) +
        'ms, retention=' +
        String(this.retentionDays) +
        'd)',
    );
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
  }

  /**
   * Delete every heartbeat older than `retentionDays`. Guarded by a simple
   * `running` flag so two overlapping ticks on a stalled DB don't pile up.
   */
  async sweep(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    const cutoff = new Date(
      Date.now() - this.retentionDays * 24 * 60 * 60 * 1000,
    );
    try {
      const result = await this.heartbeatRepo
        .createQueryBuilder()
        .delete()
        .from(ScreenHeartbeat)
        .where('received_at < :cutoff', { cutoff })
        .execute();
      const affected = result.affected ?? 0;
      if (affected > 0) {
        this.logger.log(
          'Pruned ' +
            String(affected) +
            ' heartbeats older than ' +
            cutoff.toISOString(),
        );
      }
    } catch (error: unknown) {
      const e = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Heartbeat retention sweep failed: ' + e.message,
        e.stack,
      );
    } finally {
      this.running = false;
    }
  }
}
