import { Module } from '@nestjs/common';
import { SweepCoordinatorService } from './sweep-coordinator.service';

/**
 * Leaf module for the cross-replica sweep leader lock (perf Phase 3.2).
 * Deliberately NOT `@Global()` — per the repo rule only Config/TypeOrm/
 * Throttler are global; every module that owns a periodic DB sweep imports
 * this explicitly (screens, media, billing, lifecycle, notifications,
 * referrals, organizations, preview-recordings, screen-snapshots). The Redis
 * client itself is provided by the global `RedisModule`.
 */
@Module({
  providers: [SweepCoordinatorService],
  exports: [SweepCoordinatorService],
})
export class SweepsModule {}
