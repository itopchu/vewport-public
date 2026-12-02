import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { DataSource } from 'typeorm';
import type {
  EntitySubscriberInterface,
  InsertEvent,
  UpdateEvent,
} from 'typeorm';
import { REDIS_CLIENT } from '../../../redis/redis.constants';
import { Screen } from '../../screens/entities/screen.entity';
import {
  LIVESTREAM_OVERRIDE_SIGNAL_KEY,
  LIVESTREAM_OVERRIDE_SIGNAL_REFRESH_MIN_MS,
  LIVESTREAM_OVERRIDE_SIGNAL_TTL_SECONDS,
} from './livestream-snapshot.constants';

/**
 * Cross-container "an emergency override MAY be active" signal (idle-load
 * reduction, 2026-07-21).
 *
 * Producer side: this service registers itself as a TypeORM entity
 * subscriber on `Screen`, so ANY save that persists a non-null
 * `emergencyOverrideUrl` (tenant `ScreensService.setEmergencyOverride`, the
 * admin editor which delegates to it, and the heartbeat re-saves of an
 * override-bearing screen) refreshes a Redis key with a generous TTL —
 * without touching `ScreensService` at all, which a concurrent change owns.
 * The write is fire-and-forget and throttled: it can never fail or slow the
 * screen mutation, and the heartbeat path costs at most one SET per 5 min.
 *
 * Consumer side: `LivestreamSnapshotScheduler` checks
 * {@link isOverridePossiblyActive} before its 60s Postgres query. Reads FAIL
 * OPEN — a Redis error reports `true` so an unreadable signal can only cost
 * a redundant query, never a missed emergency snapshot. Clears are lazy: the
 * key simply expires after the last override is gone (the scheduler also
 * re-asserts it while its query still finds candidates).
 */
@Injectable()
export class LivestreamSnapshotSignalService
  implements EntitySubscriberInterface<Screen>
{
  private readonly logger = new Logger(LivestreamSnapshotSignalService.name);
  /** Last successful SET, for the refresh throttle. 0 = never written. */
  private lastWriteMs = 0;

  constructor(
    dataSource: DataSource,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    // Register on the app DataSource so every process that mutates Screen
    // rows produces the signal (mirrors TypeORM's DI-subscriber recipe).
    dataSource.subscribers.push(this);
  }

  listenTo(): typeof Screen {
    return Screen;
  }

  afterInsert(event: InsertEvent<Screen>): void {
    this.onScreenPersisted(event.entity);
  }

  afterUpdate(event: UpdateEvent<Screen>): void {
    // `event.entity` is undefined for query-builder updates; those paths
    // never write `emergencyOverrideUrl`, so skipping them is correct.
    this.onScreenPersisted(event.entity as Partial<Screen> | undefined);
  }

  /**
   * Assert the "override may be active" key. Public so the scheduler can
   * re-assert it while its query still finds candidates. Fire-and-forget:
   * errors are logged, never thrown (a Redis blip must not fail a screen
   * save; the scheduler's reconciliation tick covers a lost signal).
   */
  async markOverrideActive(): Promise<void> {
    const now = Date.now();
    if (now - this.lastWriteMs < LIVESTREAM_OVERRIDE_SIGNAL_REFRESH_MIN_MS) {
      return;
    }
    try {
      await this.redis.set(
        LIVESTREAM_OVERRIDE_SIGNAL_KEY,
        '1',
        'EX',
        LIVESTREAM_OVERRIDE_SIGNAL_TTL_SECONDS,
      );
      this.lastWriteMs = now;
      this.logger.log(
        'Livestream emergency-override signal asserted (ttl=' +
          String(LIVESTREAM_OVERRIDE_SIGNAL_TTL_SECONDS) +
          's)',
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to assert livestream override signal (reconciliation tick will cover it): ' +
          err.message,
      );
    }
  }

  /**
   * FAIL-OPEN read: `true` when the signal key exists OR Redis is
   * unreadable — the scheduler must only skip its query on a POSITIVE
   * "nothing active" answer.
   */
  async isOverridePossiblyActive(): Promise<boolean> {
    try {
      const exists = await this.redis.exists(LIVESTREAM_OVERRIDE_SIGNAL_KEY);
      return exists > 0;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Livestream override signal unreadable — failing OPEN (query runs): ' +
          err.message,
      );
      return true;
    }
  }

  private onScreenPersisted(entity: Partial<Screen> | undefined): void {
    if (entity && typeof entity.emergencyOverrideUrl === 'string') {
      void this.markOverrideActive();
    }
  }
}
