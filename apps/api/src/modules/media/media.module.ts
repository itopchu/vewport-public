import { forwardRef, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LimitsModule } from '../../common/limits/limits.module';
import { SignalsModule } from '../../common/signals/signals.module';
import { StorageUsageModule } from '../../common/storage-usage/storage-usage.module';
import { RedisModule } from '../../redis/redis.module';
import { MediaProcessingDispatch } from './entities/media-processing-dispatch.entity';
import { MediaProcessingDispatchService } from './services/media-processing-dispatch.service';
import { CryptoModule } from '../../common/crypto/crypto.module';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { WorkersModule } from '../../workers/workers.module';
import { MEDIA_QUEUE } from '../../workers/media.constants';
import { OFFICE_CONVERT_QUEUE } from '../../workers/office-convert.constants';
import { MediaController } from './media.controller';
import { MediaFoldersController } from './media-folders.controller';
import { FontsController } from './fonts.controller';
import { WidgetPluginsController } from './widget-plugins.controller';
import { PlayerHlsController } from './player-hls.controller';
import { MediaService } from './media.service';
import { FontsService } from './services/fonts.service';
import { WidgetPluginsService } from './services/widget-plugins.service';
import { MediaFoldersService } from './services/media-folders.service';
import { MediaAsset } from './entities/media-asset.entity';
import { MediaContent } from './entities/media-content.entity';
import { AgentMediaImport } from './entities/agent-media-import.entity';
import { ImmutableMediaLoaderService } from './services/immutable-media-loader.service';
import { MediaFolder } from './entities/media-folder.entity';
import { StreamConnection } from './entities/stream-connection.entity';
import { WidgetPlugin } from './entities/widget-plugin.entity';
import { WidgetBundleInstall } from './entities/widget-bundle-install.entity';
import { MediaCleanupJob } from './entities/media-cleanup-job.entity';
import { WidgetBundleStorageService } from './services/widget-bundle-storage.service';
import { WidgetBundlePreparationService } from './services/widget-bundle-preparation.service';
import { MediaCleanupService } from './services/media-cleanup.service';
import { CdnPurgeService } from './cdn-purge.service';
import { SweepsModule } from '../../common/sweeps/sweeps.module';
import { BlobGcSweepService } from './services/blob-gc-sweep.service';
import { HlsTokenBackfillService } from './services/hls-token-backfill.service';
import { MediaTokenService } from './services/media-token.service';
import { MediaUrlSigner } from './services/media-url-signer.service';
import { PendingUploadSweepService } from './services/pending-upload-sweep.service';
import { MediaUploadGrant } from './entities/media-upload-grant.entity';
import { MediaUploadGrantsService } from './services/media-upload-grants.service';
import { MediaUploadTransportService } from './services/media-upload-transport.service';
import { MediaUploadGrantsController } from './media-upload-grants.controller';
import { MediaUploadHttpController } from './media-upload-http.controller';
import { MediaUploadHttpService } from './services/media-upload-http.service';
import { PlayerHlsUrlSigner } from './services/player-hls-url-signer.service';
import { PlayerPayloadSigner } from './services/player-payload-signer.service';
import { StreamAuthResolver } from './services/stream-auth-resolver.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      MediaAsset,
      MediaContent,
      AgentMediaImport,
      MediaFolder,
      StreamConnection,
      WidgetPlugin,
      WidgetBundleInstall,
      MediaCleanupJob,
      MediaUploadGrant,
      MediaProcessingDispatch,
    ]),
    BullModule.registerQueue({ name: MEDIA_QUEUE }),
    // P1b — producer handle for the office/deck conversion queue so
    // MediaService can enqueue a `.pptx`/`.pdf` for per-page rendering.
    BullModule.registerQueue({ name: OFFICE_CONVERT_QUEUE }),
    LimitsModule,
    SignalsModule,
    StorageUsageModule,
    CryptoModule,
    forwardRef(() => ApiKeysModule),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    WorkersModule,
    RedisModule,
    // Cross-replica sweep leader lock for blob-GC + pending-upload (perf 3.2).
    SweepsModule,
  ],
  // MediaFoldersController and PlayerHlsController are declared FIRST so
  // their static `media/folders` / `media/player-hls/...` routes register
  // before MediaController's `media/:id` and are never shadowed by the
  // wildcard param route.
  controllers: [
    MediaFoldersController,
    FontsController,
    WidgetPluginsController,
    PlayerHlsController,
    MediaUploadHttpController,
    MediaUploadGrantsController,
    MediaController,
  ],
  providers: [
    MediaService,
    MediaUploadGrantsService,
    MediaUploadTransportService,
    MediaUploadHttpService,
    MediaProcessingDispatchService,
    ImmutableMediaLoaderService,
    FontsService,
    WidgetPluginsService,
    WidgetBundleStorageService,
    WidgetBundlePreparationService,
    MediaCleanupService,
    MediaFoldersService,
    CdnPurgeService,
    MediaTokenService,
    MediaUrlSigner,
    PlayerHlsUrlSigner,
    PlayerPayloadSigner,
    PendingUploadSweepService,
    BlobGcSweepService,
    HlsTokenBackfillService,
    StreamAuthResolver,
  ],
  exports: [
    MediaService,
    ImmutableMediaLoaderService,
    FontsService,
    WidgetPluginsService,
    MediaTokenService,
    MediaUrlSigner,
    PlayerHlsUrlSigner,
    PlayerPayloadSigner,
    // Admin-triggered legacy twin backfill — consumed by AdminController's
    // POST admin/maintenance/hls-token-backfill (AdminModule imports this
    // module already).
    HlsTokenBackfillService,
    StreamAuthResolver,
    TypeOrmModule,
  ],
})
export class MediaModule {}
