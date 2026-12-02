import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SignalsModule } from '../../common/signals/signals.module';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { AuthModule } from '../auth/auth.module';
import { CompositionsModule } from '../compositions/compositions.module';
import { Design } from '../designs/entities/design.entity';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { MediaModule } from '../media/media.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { ScreensModule } from '../screens/screens.module';
import { PlaylistItem } from './entities/playlist-item.entity';
import { Playlist } from './entities/playlist.entity';
import { PlaylistsController } from './playlists.controller';
import { PlaylistsService } from './playlists.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Playlist, PlaylistItem, Design, MediaAsset]),
    forwardRef(() => ApiKeysModule),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => ScreensModule),
    forwardRef(() => CompositionsModule),
    // Provides PlayerPayloadSigner so the in-portal preview's /resolved
    // payload gets the same media-URL presigning the player path uses.
    forwardRef(() => MediaModule),
    // Leaf module (no forwardRef needed) carrying the in-process
    // playlist-changed signal that invalidates the video-wall ticker's
    // zone-playlist cache without a PlaylistsModule → VideoWallsModule cycle.
    SignalsModule,
  ],
  controllers: [PlaylistsController],
  providers: [PlaylistsService],
  exports: [PlaylistsService, TypeOrmModule],
})
export class PlaylistsModule {}
