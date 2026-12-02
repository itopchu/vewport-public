import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { AuthModule } from '../auth/auth.module';
import { Design } from '../designs/entities/design.entity';
import { DesignsModule } from '../designs/designs.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { Playlist } from '../playlists/entities/playlist.entity';
import { PlaylistsModule } from '../playlists/playlists.module';
import { RedisModule } from '../../redis/redis.module';
import { ScreenGroup } from '../screen-groups/entities/screen-group.entity';
import { Screen } from '../screens/entities/screen.entity';
import { ScreensModule } from '../screens/screens.module';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { Schedule } from './entities/schedule.entity';
import { ScheduleIcalService } from './schedule-ical.service';
import { ScheduleOccupancyService } from './schedule-occupancy.service';
import { ScheduleResolverService } from './schedule-resolver.service';
import { ScheduleTickerService } from './schedule-ticker.service';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Schedule, Screen, ScreenGroup, Design, Playlist]),
    RedisModule,
    forwardRef(() => ApiKeysModule),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => ScreensModule),
    forwardRef(() => DesignsModule),
    forwardRef(() => PlaylistsModule),
    forwardRef(() => WebhooksModule),
  ],
  controllers: [SchedulesController],
  providers: [
    SchedulesService,
    ScheduleResolverService,
    ScheduleTickerService,
    ScheduleIcalService,
    ScheduleOccupancyService,
  ],
  exports: [
    SchedulesService,
    ScheduleResolverService,
    ScheduleTickerService,
    ScheduleIcalService,
    ScheduleOccupancyService,
  ],
})
export class SchedulesModule {}
