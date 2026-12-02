import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { MediaModule } from '../media/media.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { Screen } from '../screens/entities/screen.entity';
import { NotificationEvent } from './entities/notification-event.entity';
import { NotificationRule } from './entities/notification-rule.entity';
import { NotificationEvaluatorService } from './notification-evaluator.service';
import { NotificationRulesController } from './notification-rules.controller';
import { NotificationRulesService } from './notification-rules.service';
import { SweepsModule } from '../../common/sweeps/sweeps.module';
import { NotificationSchedulerService } from './notification-scheduler.service';

/**
 * Notification / alerting module (EMAIL-only subset).
 *
 * Owns:
 *  - the `NotificationRule` + `NotificationEvent` entities;
 *  - the `/v1/notification-rules` CRUD surface
 *    ({@link NotificationRulesController} + {@link NotificationRulesService});
 *  - {@link NotificationEvaluatorService}, which answers "which subjects
 *    currently breach this rule?";
 *  - {@link NotificationSchedulerService}, a `setInterval`-driven sweep
 *    (~60s) that turns evaluator snapshots into fire-once-per-transition
 *    alert emails.
 *
 * Reused infrastructure (deliberately not re-implemented):
 *  - `MailService` — the existing real-SMTP-with-retry transport
 *    (provided globally by `MailModule`).
 *  - `MediaService.getUsage` — the existing storage-usage + plan-limit
 *    computation (via `MediaModule`).
 *  - The `Screen.lastSeenAt` heartbeat signal — the same column
 *    `OfflineGraceService` uses for online/offline.
 *
 * `Screen` is registered read-only via `TypeOrmModule.forFeature` so the
 * evaluator can query screen state without importing `ScreensModule`
 * (which would create a heavier dependency graph).
 *
 * `AuthModule` and `OrganizationsModule` are `forwardRef`-wrapped for
 * consistency with the rest of the codebase — they supply the
 * controller's `JwtAuthGuard`, `TenantGuard`, and `RolesGuard`.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([NotificationRule, NotificationEvent, Screen]),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    MediaModule,
    // Cross-replica sweep leader lock for the rules scheduler (perf 3.2).
    SweepsModule,
  ],
  controllers: [NotificationRulesController],
  providers: [
    NotificationRulesService,
    NotificationEvaluatorService,
    NotificationSchedulerService,
  ],
  exports: [NotificationRulesService],
})
export class NotificationsModule {}
