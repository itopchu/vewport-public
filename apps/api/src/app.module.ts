import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { ClientIpThrottlerGuard } from './common/guards/client-ip-throttler.guard';
import { TypeOrmModule } from '@nestjs/typeorm';
import { validateEnv } from './config/app.config';
import { buildTypeOrmOptions } from './config/database.config';
import { SanitizedDataSource } from './common/database/sanitized-data-source.util';
import { buildRedisOptions } from './config/redis.config';
import type { EnvConfig } from './config/app.config';
import { MailModule } from './mail/mail.module';
import { RedisModule } from './redis/redis.module';
import { REDIS_CLIENT } from './redis/redis.constants';
import { RedisThrottlerStorage } from './redis/redis-throttler.storage';
import type { Redis } from 'ioredis';
import { AdminModule } from './modules/admin/admin.module';
import { AdminAuthModule } from './modules/admin-auth/admin-auth.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { ApiKeysModule } from './modules/api-keys/api-keys.module';
import { AuditLogModule } from './modules/audit-log/audit-log.module';
import { AuthModule } from './modules/auth/auth.module';
import { BillingModule } from './modules/billing/billing.module';
import { CompositionsModule } from './modules/compositions/compositions.module';
import { DesignsModule } from './modules/designs/designs.module';
import { HealthModule } from './modules/health/health.module';
import { VideoWallsModule } from './modules/video-walls/video-walls.module';
import { MediaModule } from './modules/media/media.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { OnboardingModule } from './modules/onboarding/onboarding.module';
import { PreviewRecordingsModule } from './modules/preview-recordings/preview-recordings.module';
import { PlaylistsModule } from './modules/playlists/playlists.module';
import { SchedulesModule } from './modules/schedules/schedules.module';
import { TemplatesModule } from './modules/templates/templates.module';
import { WidgetsModule } from './modules/widgets/widgets.module';
import { CanvaModule } from './modules/canva/canva.module';
import { DataSourcesModule } from './modules/data-sources/data-sources.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { PairingModule } from './modules/pairing/pairing.module';
import { PlayerApiModule } from './modules/player-api/player-api.module';
import { ScreenDiagnosticsModule } from './modules/screen-diagnostics/screen-diagnostics.module';
import { ScreenGroupsModule } from './modules/screen-groups/screen-groups.module';
import { ScreenSnapshotsModule } from './modules/screen-snapshots/screen-snapshots.module';
import { ScreensModule } from './modules/screens/screens.module';
import { SitesModule } from './modules/sites/sites.module';
import { AlertsModule } from './modules/alerts/alerts.module';
import { KioskModule } from './modules/kiosk/kiosk.module';
import { AgentModule } from './modules/agent/agent.module';
import { UsersModule } from './modules/users/users.module';
import { WebhooksModule } from './modules/webhooks/webhooks.module';
import { LeadsModule } from './modules/leads/leads.module';
import { LifecycleModule } from './modules/lifecycle/lifecycle.module';
import { ReferralsModule } from './modules/referrals/referrals.module';
import { WorkersModule } from './workers/workers.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
      envFilePath: ['.env.local', '.env'],
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>) => buildTypeOrmOptions(config),
      dataSourceFactory: async (options) => {
        if (!options) throw new Error('Database configuration is unavailable');
        return new SanitizedDataSource(options);
      },
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService, REDIS_CLIENT],
      useFactory: (
        config: ConfigService<EnvConfig, true>,
        redis: Redis,
      ) => ({
        throttlers: [
          {
            ttl: config.get('THROTTLE_TTL', { infer: true }),
            limit: config.get('THROTTLE_LIMIT', { infer: true }),
          },
        ],
        // Shared Redis data with a bounded owned limiter connection; the
        // in-memory default counts per
        // replica (N replicas => N× the real limit) and resets on every
        // restart. See RedisThrottlerStorage.
        storage: new RedisThrottlerStorage(redis, {
          commandTimeoutMs: config.get('THROTTLE_REDIS_TIMEOUT_MS', { infer: true }),
        }),
      }),
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>) => ({
        connection: buildRedisOptions(config),
      }),
    }),
    RedisModule,
    MailModule,
    UsersModule,
    OrganizationsModule,
    AuthModule,
    LifecycleModule,
    ReferralsModule,
    PairingModule,
    ScreensModule,
    SitesModule,
    ScreenGroupsModule,
    AlertsModule,
    AgentModule,
    ScreenDiagnosticsModule,
    ScreenSnapshotsModule,
    DesignsModule,
    CompositionsModule,
    VideoWallsModule,
    MediaModule,
    PreviewRecordingsModule,
    PlaylistsModule,
    SchedulesModule,
    TemplatesModule,
    WidgetsModule,
    CanvaModule,
    DataSourcesModule,
    KioskModule,
    WorkersModule,
    PlayerApiModule,
    AnalyticsModule,
    BillingModule,
    OnboardingModule,
    AdminAuthModule,
    AdminModule,
    ApiKeysModule,
    AuditLogModule,
    NotificationsModule,
    WebhooksModule,
    LeadsModule,
    HealthModule,
  ],
  providers: [
    // Keys the rate limiter on the real client IP (CF-Connecting-IP →
    // resolved req.ip → first X-Forwarded-For hop). The stock
    // ThrottlerGuard would bucket every request behind the proxy under one
    // key. Requires `trust proxy` set in main.ts (TRUST_PROXY_HOPS).
    { provide: APP_GUARD, useClass: ClientIpThrottlerGuard },
  ],
})
export class AppModule {}
