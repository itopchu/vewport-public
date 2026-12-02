import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { Design } from '../designs/entities/design.entity';
import { OrganizationsModule } from '../organizations/organizations.module';
import { Organization } from '../organizations/entities/organization.entity';
import { PlayerApiModule } from '../player-api/player-api.module';
import { Screen } from '../screens/entities/screen.entity';
import { ScreenHeartbeat } from '../screens/entities/screen-heartbeat.entity';
import { ScreensModule } from '../screens/screens.module';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { ProductAnalyticsService } from './product-analytics.service';
import { PlayEventEntity } from './entities/play-event.entity';

/**
 * Analytics module — owns `play_events` and the read-side reporting surface.
 *
 * Notes:
 *   - RedisModule is marked @Global so no explicit import is needed here.
 *   - PlayerApiModule is pulled in for the ScreenTokenGuard + CurrentScreen
 *     decorator used by `POST /v1/analytics/events`.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      PlayEventEntity,
      Screen,
      ScreenHeartbeat,
      Organization,
      Design,
    ]),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => ScreensModule),
    forwardRef(() => PlayerApiModule),
  ],
  controllers: [AnalyticsController],
  providers: [AnalyticsService, ProductAnalyticsService],
  exports: [AnalyticsService, ProductAnalyticsService],
})
export class AnalyticsModule {}
