import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Design } from '../designs/entities/design.entity';
import { MediaModule } from '../media/media.module';
import { Organization } from '../organizations/entities/organization.entity';
import { OrganizationsModule } from '../organizations/organizations.module';
import { Screen } from '../screens/entities/screen.entity';
import { VideoWall } from '../video-walls/entities/video-wall.entity';
import { VideoWallTile } from '../video-walls/entities/video-wall-tile.entity';
import { PairingModule } from '../pairing/pairing.module';
import { PlaylistsModule } from '../playlists/playlists.module';
import { ScreensModule } from '../screens/screens.module';
import { WidgetsModule } from '../widgets/widgets.module';
import { DataSourcesModule } from '../data-sources/data-sources.module';
import { PlayerApiController } from './player-api.controller';
import { PlayerWidgetsController } from './player-widgets.controller';
import { PlayerConfigBuilder } from './player-config.builder';
import { TilePlayerService } from './tile-player.service';
import { ScreenTokenGuard } from './guards/screen-token.guard';
import { TileTokenGuard } from './guards/tile-token.guard';
import { DeviceAuthSessionGuard } from './guards/device-auth-session.guard';
import { RecorderTokenService } from './recorder-token.service';

@Module({
  imports: [
    // Video-wall full fork Phase 3: the `VideoWallTile` + `VideoWall` repos are
    // registered HERE (read/mint by TilePlayerService + the tile config builder)
    // rather than by importing VideoWallsModule — keeping the player module free
    // of a new module cycle (VideoWallsModule → ScreensModule → PlayerApiModule).
    TypeOrmModule.forFeature([Screen, Organization, Design, VideoWall, VideoWallTile]),
    forwardRef(() => OrganizationsModule),
    PairingModule,
    forwardRef(() => PlaylistsModule),
    forwardRef(() => ScreensModule),
    MediaModule,
    // Player-scoped widget-data proxy (SECURITY.md I-35): the new
    // PlayerWidgetsController delegates to the SAME WidgetsService the user
    // route uses (no duplicated widget logic) and resolves saved data sources
    // via DataSourcesService against the guard-bound screen's org. Neither
    // module imports PlayerApiModule, so no new cycle.
    WidgetsModule,
    DataSourcesModule,
  ],
  controllers: [PlayerApiController, PlayerWidgetsController],
  // PlayerConfigBuilder is exported so ScreensService can construct the
  // identical PairResponseDto for the new add-first-then-scan bind path
  // (Issue 2). ScreensModule imports PlayerApiModule via forwardRef to break
  // the cycle (PlayerApiModule already imports ScreensModule).
  // RecorderTokenService is exported so ScreensService can MINT a recorder
  // grant at screen-recording enqueue time; the ScreenTokenGuard (also here)
  // VERIFIES it on the player content path.
  // TilePlayerService + TileTokenGuard are the wall-native tile player surface
  // (the video-wall full fork) — always live since the P7 cutover.
  providers: [
    ScreenTokenGuard,
    TileTokenGuard,
    // Device-auth sign-in (TV device-code flow, I-38): authenticates the two
    // post-approval endpoints against the short-lived device-claim session.
    DeviceAuthSessionGuard,
    PlayerConfigBuilder,
    TilePlayerService,
    RecorderTokenService,
  ],
  exports: [ScreenTokenGuard, PlayerConfigBuilder, RecorderTokenService],
})
export class PlayerApiModule {}
