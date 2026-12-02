import { forwardRef, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SignalsModule } from '../../common/signals/signals.module';
import { WorkersModule } from '../../workers/workers.module';
import { THUMBNAIL_QUEUE } from '../../workers/thumbnail.constants';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { PairingModule } from '../pairing/pairing.module';
import { PlaylistsModule } from '../playlists/playlists.module';
import { ScreensModule } from '../screens/screens.module';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { VideoWall } from './entities/video-wall.entity';
import { VideoWallTile } from './entities/video-wall-tile.entity';
import { VideoWallTickerService } from './video-wall-ticker.service';
import { VideoWallTilesController } from './video-wall-tiles.controller';
import { VideoWallTilesService } from './video-wall-tiles.service';
import { VideoWallsController } from './video-walls.controller';
import { VideoWallsService } from './video-walls.service';

/**
 * VideoWalls module — the org-scoped `/v1/video-walls` spatial-canvas resource.
 *
 * Owns the {@link VideoWall} entity and the {@link VideoWallsController} +
 * {@link VideoWallsService} CRUD pair. `AuthModule` and `OrganizationsModule`
 * are `forwardRef`-wrapped: they supply the controller's `JwtAuthGuard`,
 * `TenantGuard`, and `RolesGuard` — exactly how `WebhooksModule` and
 * `DesignsModule` wire their auth dependencies.
 *
 * `VideoWallsService` is exported so later slices (the player render
 * pipeline, the schedule indirection) can resolve a video wall by id
 * without re-implementing the tenant-isolated read path.
 * `VideoWallTilesService` is exported so the platform-admin editor can
 * delegate cross-org tile list / create / patch / delete to the SAME
 * tenant logic (mirroring how it delegates wall saves to VideoWallsService).
 *
 * `ScreensModule` supplies `ScreensGateway` for the wall-room
 * `config:updated` push after a wall edit / delete; it is
 * `forwardRef`-wrapped to stay safe against any future back-reference
 * from the screens module to video walls.
 */
@Module({
  imports: [
    // MediaAsset is registered here (not via MediaModule) so the
    // per-client cross-user media reference validator (Phase 4b) can
    // query ownership directly without taking on the entire media
    // module's worker / S3 / signer stack.
    // `VideoWallTile` is the wall-native tile resource — the ONLY way a wall
    // reaches a physical panel since the P7 cutover — owned by this module
    // and managed by VideoWallTilesService.
    TypeOrmModule.forFeature([VideoWall, VideoWallTile, MediaAsset]),
    // Thumbnail pipeline (Feature 7): register the `thumbnail-gen` producer
    // queue and import WorkersModule (which hosts the ThumbnailProcessor +
    // storage binding), mirroring DesignsModule / CompositionsModule.
    BullModule.registerQueue({ name: THUMBNAIL_QUEUE }),
    WorkersModule,
    // PairingModule (a leaf — exports PairingService) backs the wall-native tile
    // pairing-code issuance; no cycle.
    PairingModule,
    // SignalsModule (a leaf) carries the in-process tile-online wake signal
    // from ScreensGateway to the dormant VideoWallTickerService without a
    // circular ScreensModule ↔ VideoWallsModule import.
    SignalsModule,
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => ScreensModule),
    forwardRef(() => PlaylistsModule),
  ],
  controllers: [VideoWallsController, VideoWallTilesController],
  providers: [VideoWallsService, VideoWallTickerService, VideoWallTilesService],
  exports: [VideoWallsService, VideoWallTilesService, TypeOrmModule],
})
export class VideoWallsModule {}
