import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { ScreensModule } from '../screens/screens.module';
import { UsersModule } from '../users/users.module';
import { Organization } from '../organizations/entities/organization.entity';
import { Design } from '../designs/entities/design.entity';
import { Composition } from '../compositions/entities/composition.entity';
import { Playlist } from '../playlists/entities/playlist.entity';
import { PlaylistItem } from '../playlists/entities/playlist-item.entity';
import { Screen } from '../screens/entities/screen.entity';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { VideoWall } from '../video-walls/entities/video-wall.entity';
import { Schedule } from '../schedules/entities/schedule.entity';
import { ScreenGroup } from '../screen-groups/entities/screen-group.entity';
import { WorkersModule } from '../../workers/workers.module';
import { OnboardingController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';

/**
 * First-run onboarding: the welcome questionnaire + the tailored sample
 * workspace seeder. Registers the content entities for direct (isSample-aware)
 * persistence; imports AuthModule (JwtAuthGuard) and OrganizationsModule
 * (TenantGuard → OrganizationsService) for the route guards, and WorkersModule
 * for the MEDIA_STORAGE object-store client used to upload the seeded brand
 * images. Registering MediaAsset + VideoWall here is enough to inject their
 * repositories — we deliberately do NOT import Media/VideoWalls modules.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Organization,
      Design,
      Composition,
      Playlist,
      PlaylistItem,
      Screen,
      MediaAsset,
      VideoWall,
      // Feature-usage probes (contextual tips) — existence checks only.
      Schedule,
      ScreenGroup,
    ]),
    forwardRef(() => AuthModule),
    OrganizationsModule,
    forwardRef(() => UsersModule),
    forwardRef(() => ScreensModule),
    WorkersModule,
  ],
  controllers: [OnboardingController],
  providers: [OnboardingService],
  exports: [OnboardingService],
})
export class OnboardingModule {}
