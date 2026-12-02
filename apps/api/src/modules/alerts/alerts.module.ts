import { BullModule } from '@nestjs/bullmq';
import { forwardRef, Module, type Provider } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { gatedQueueWorkerProvider } from '../../workers/gated-queue-worker.provider';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { ScreensModule } from '../screens/screens.module';
import { ScreenGroupsModule } from '../screen-groups/screen-groups.module';
import { TemplatesModule } from '../templates/templates.module';
import { AlertBroadcast } from './entities/alert-broadcast.entity';
import { AlertsController } from './alerts.controller';
import { AlertsService } from './alerts.service';
import { AlertExpiryProcessor } from './alert-expiry.processor';
import { CapPollerService } from './cap-poller.service';
import {
  ALERT_EXPIRY_DEFAULT_JOB_OPTIONS,
  ALERTS_QUEUE,
} from './alerts.constants';

/**
 * Role-gated consumer (QUEUE_WORKERS_ENABLED) — the auto-restore worker only
 * attaches in processes that run the shared queue workers, so the recorder
 * container doesn't hold a duplicate idle worker on the `alert-expiry` queue.
 * Delayed-job promotion is unaffected: BullMQ bounds the blocking wait by the
 * next delayed-job timestamp, and the api (workers enabled) drains it.
 */
const alertExpiryProcessorProvider: Provider = gatedQueueWorkerProvider({
  processor: AlertExpiryProcessor,
  dependencies: [AlertsService],
  create: (alerts: AlertsService) => new AlertExpiryProcessor(alerts),
});

/**
 * P2 — Emergency Alert.
 *
 * Owns the broadcast lifecycle (`AlertsService`), the always-on auto-restore
 * consumer (`AlertExpiryProcessor` drains the `alert-expiry` queue this module
 * registers), and the env-gated/dark CAP poller (`CapPollerService`).
 *
 * One-way dependency on ScreensModule: AlertsService sets/clears the per-screen
 * priority-0 alert pointer through `ScreensService` (the existing override
 * primitive + REALTIME fan-out). ScreensModule does NOT import AlertsModule — it
 * only registers the `AlertBroadcast` repo so its resolver can read baked alert
 * content — so there is no module cycle.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([AlertBroadcast]),
    BullModule.registerQueue({
      name: ALERTS_QUEUE,
      defaultJobOptions: ALERT_EXPIRY_DEFAULT_JOB_OPTIONS,
    }),
    ScreensModule,
    ScreenGroupsModule,
    TemplatesModule,
    AuditLogModule,
    // The controller's class-level `@UseGuards(DualAuthGuard, …)` needs the
    // cross-cutting guards in this module's DI context: ApiKeysModule exports
    // DualAuthGuard + ApiKeyGuard, AuthModule exports JwtAuthGuard (mirrors
    // ScreensModule). forwardRef matches the screens pattern and is harmless.
    forwardRef(() => ApiKeysModule),
    forwardRef(() => AuthModule),
    // TenantGuard injects OrganizationsService.
    forwardRef(() => OrganizationsModule),
  ],
  controllers: [AlertsController],
  providers: [AlertsService, alertExpiryProcessorProvider, CapPollerService],
  exports: [AlertsService],
})
export class AlertsModule {}
