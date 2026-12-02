import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MediaAsset } from '../../modules/media/entities/media-asset.entity';
import { MediaContent } from '../../modules/media/entities/media-content.entity';
import { Design } from '../../modules/designs/entities/design.entity';
import { Composition } from '../../modules/compositions/entities/composition.entity';
import { Playlist } from '../../modules/playlists/entities/playlist.entity';
import { VideoWall } from '../../modules/video-walls/entities/video-wall.entity';
import { PreviewRecording } from '../../modules/preview-recordings/entities/preview-recording.entity';
import { StorageUsageService } from './storage-usage.service';
import { SoftwareRightsService } from '../limits/software-rights.service';
import { WidgetPlugin } from '../../modules/media/entities/widget-plugin.entity';
import { MediaCleanupJob } from '../../modules/media/entities/media-cleanup-job.entity';

/**
 * Provides {@link StorageUsageService} + the read-only repositories it
 * aggregates over. Any module that needs the true storage footprint (the
 * media usage endpoint, the storage limit guard) imports this module.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      MediaAsset,
      MediaContent,
      Design,
      Composition,
      Playlist,
      VideoWall,
      PreviewRecording,
      WidgetPlugin,
      MediaCleanupJob,
    ]),
  ],
  // Startup-only rights policy is shared with all resource admission callers;
  // this module is already re-exported by LimitsModule for local guard contexts.
  providers: [StorageUsageService, SoftwareRightsService],
  exports: [StorageUsageService, SoftwareRightsService],
})
export class StorageUsageModule {}
