import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Design } from '../../modules/designs/entities/design.entity';
import { MediaAsset } from '../../modules/media/entities/media-asset.entity';
import { Membership } from '../../modules/organizations/entities/membership.entity';
import { Organization } from '../../modules/organizations/entities/organization.entity';
import { PreviewRecording } from '../../modules/preview-recordings/entities/preview-recording.entity';
import { Screen } from '../../modules/screens/entities/screen.entity';
import { VideoWallTile } from '../../modules/video-walls/entities/video-wall-tile.entity';
import { LimitsGuard } from '../guards/limits.guard';
import { ScreenQuotaService } from '../../modules/screens/screen-quota.service';
import { StorageUsageModule } from '../storage-usage/storage-usage.module';

/**
 * Provides `LimitsGuard` + the repositories it needs. Any module that wires
 * `@CheckLimit()` + `@UseGuards(LimitsGuard)` on one of its endpoints must
 * import this module so Nest can instantiate the guard. The storage-kind
 * check delegates to StorageUsageService, so the storage module is imported
 * here too.
 */
@Module({
  imports: [
    // VideoWallTile is registered so ScreenQuotaService (the canonical
    // paired-display counter the screens-kind check now delegates to) can count
    // paired tiles alongside paired screens from inside this module's context.
    TypeOrmModule.forFeature([Organization, Screen, VideoWallTile, Design, MediaAsset, Membership, PreviewRecording]),
    StorageUsageModule,
  ],
  // ScreenQuotaService is provided here (NOT imported from ScreensModule) so the
  // LimitsGuard's `screens` check can inject the single canonical paired-count
  // helper without pulling in ScreensService — that direct import is the cycle
  // (LimitsModule is imported BY ScreensModule) the separate service exists to
  // avoid. It depends only on the three repos registered above, so a second
  // local instance is behaviourally identical to the ScreensModule one.
  providers: [LimitsGuard, ScreenQuotaService],
  // Re-export StorageUsageModule: LimitsGuard is instantiated in each
  // consuming module's context (via @UseGuards), so its StorageUsageService
  // dependency must be visible there too — not just inside this module.
  exports: [LimitsGuard, ScreenQuotaService, TypeOrmModule, StorageUsageModule],
})
export class LimitsModule {}
