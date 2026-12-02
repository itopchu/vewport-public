import { BullModule } from '@nestjs/bullmq';
import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LimitsModule } from '../../common/limits/limits.module';
import { SignalsModule } from '../../common/signals/signals.module';
import { SCREEN_RECORDING_QUEUE } from '../../workers/screen-recording.constants';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { AuthModule } from '../auth/auth.module';
import { Design } from '../designs/entities/design.entity';
import { VideoWall } from '../video-walls/entities/video-wall.entity';
import { VideoWallTile } from '../video-walls/entities/video-wall-tile.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { AlertBroadcast } from '../alerts/entities/alert-broadcast.entity';
import { KioskModule } from '../kiosk/kiosk.module';
import { MediaModule } from '../media/media.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { PairingModule } from '../pairing/pairing.module';
import { PlayerApiModule } from '../player-api/player-api.module';
import { PlaylistsModule } from '../playlists/playlists.module';
import { PreviewRecordingsModule } from '../preview-recordings/preview-recordings.module';
import { SchedulesModule } from '../schedules/schedules.module';
import { SitesModule } from '../sites/sites.module';
import { UsersModule } from '../users/users.module';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { ScreenSnapshotsModule } from '../screen-snapshots/screen-snapshots.module';
import { Screen } from './entities/screen.entity';
import { ScreenHeartbeat } from './entities/screen-heartbeat.entity';
import { DashboardGateway } from './gateways/dashboard.gateway';
import { SweepsModule } from '../../common/sweeps/sweeps.module';
import { OfflineGraceService } from './gateways/offline-grace.service';
import { ScreenPresenceService } from './gateways/screen-presence.service';
import { ScreensGateway } from './gateways/screens.gateway';
import { ScreenIdPipe } from './pipes/screen-id.pipe';
import { PreviewTokenController } from './preview-token.controller';
import { PreviewTokenService } from './preview-token.service';
import { ScreensController } from './screens.controller';
import { ScreensService } from './screens.service';
import { ScreenQuotaService } from './screen-quota.service';
import { HeartbeatRetentionService } from './services/heartbeat-retention.service';
import { PairingBurstAlertService } from './services/pairing-burst-alert.service';
import { PlayerConfigEtagCacheService } from './services/player-config-etag-cache.service';
import { PreviewSessionService } from './services/preview-session.service';

@Module({
  imports: [
    // Cross-replica sweep leader lock for offline-grace + heartbeat
    // retention (perf 3.2).
    SweepsModule,
    // P2 — the AlertBroadcast repo (read-only) lets the resolver's priority-0
    // branch deliver baked alert content. Registering only the repo (not
    // AlertsService) keeps the dependency one-way: AlertsModule imports
    // ScreensModule to set/clear the per-screen alert pointer.
    TypeOrmModule.forFeature([
      Screen,
      ScreenHeartbeat,
      Design,
      VideoWall,
      // Paired-display quota: ScreenQuotaService counts paired tiles alongside
      // paired screens, and reads the org's effective cap, so both repos are
      // registered here. Tiles are dormant (NULL) today but counted so Phase 3
      // wall-native pairing inherits enforcement.
      VideoWallTile,
      Organization,
      AlertBroadcast,
    ]),
    LimitsModule,
    // Leaf signal module: the gateway's tile-connect handler fires the
    // video-wall wake signal through it (the dormant ticker in
    // VideoWallsModule subscribes) — avoids a circular module import, since
    // VideoWallsModule already imports ScreensModule.
    SignalsModule,
    forwardRef(() => ApiKeysModule),
    forwardRef(() => AuditLogModule),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    forwardRef(() => PairingModule),
    // Issue 2 — ScreensService.bindDevice reuses PlayerConfigBuilder exported
    // by PlayerApiModule to build the PairResponseDto. forwardRef BOTH ways
    // breaks the cycle (PlayerApiModule imports ScreensModule via forwardRef).
    forwardRef(() => PlayerApiModule),
    forwardRef(() => PlaylistsModule),
    forwardRef(() => SchedulesModule),
    // Multi-site: SitesService resolves/validates a screen's site at create +
    // move. SitesModule does NOT import ScreensModule (it only registers the
    // Screen repo via forFeature for its delete-guard count), so a direct
    // import is cycle-free — no forwardRef needed.
    SitesModule,
    forwardRef(() => UsersModule),
    forwardRef(() => WebhooksModule),
    MediaModule,
    // Kiosk layer — the gateway routes the inbound `kiosk:event` into
    // KioskService. forwardRef keeps it safe even though KioskModule does not
    // import ScreensModule back (it registers the Screen repo directly).
    forwardRef(() => KioskModule),
    forwardRef(() => ScreenSnapshotsModule),
    // Screen-capture (SA-16 / ST-11). PreviewRecordingsModule exports the
    // recording service (row + presigned upload) and is safe to import
    // directly — it does NOT import ScreensModule, so no cycle. The
    // producer-side handle for the headless-recorder queue is registered
    // here so ScreensService can `@InjectQueue` it (queue defaults are owned
    // by WorkersModule). StorageUsageService for the quota refusal arrives via
    // LimitsModule (which re-exports StorageUsageModule).
    forwardRef(() => PreviewRecordingsModule),
    BullModule.registerQueue({ name: SCREEN_RECORDING_QUEUE }),
  ],
  controllers: [ScreensController, PreviewTokenController],
  providers: [
    ScreensService,
    ScreenQuotaService,
    ScreensGateway,
    DashboardGateway,
    ScreenPresenceService,
    OfflineGraceService,
    HeartbeatRetentionService,
    PairingBurstAlertService,
    // Perf 3.6 — per-screen config-ETag fast path. Lives HERE (not in
    // PlayerApiModule) because the invalidation chokepoints are here: the
    // gateway's player-facing emit funnels and ScreensService's non-pushing
    // screen mutations.
    PlayerConfigEtagCacheService,
    PreviewSessionService,
    PreviewTokenService,
    ScreenIdPipe,
  ],
  exports: [
    ScreensService,
    // Exported as the SINGLE source of truth for paired-display quota usage:
    // the player-api pair() controller and the billing-usage service inject it
    // to count paired displays without re-implementing the predicate.
    ScreenQuotaService,
    ScreensGateway,
    ScreenPresenceService,
    // Exported so PlayerApiController's GET /config fast path can answer a
    // conditional refetch from the cached ETag (PlayerApiModule imports this
    // module via forwardRef).
    PlayerConfigEtagCacheService,
    // Exported so PlayerApiController (legacy device-typed pair() path) can fire
    // the same best-effort burst alert as ScreensService.bindDevice on over-cap.
    PairingBurstAlertService,
    PreviewSessionService,
    PreviewTokenService,
    ScreenIdPipe,
    TypeOrmModule,
  ],
})
export class ScreensModule {}
