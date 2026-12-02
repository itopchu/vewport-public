import { BullModule } from '@nestjs/bullmq';
import { forwardRef, Module, type Provider } from '@nestjs/common';
import { getRepositoryToken, TypeOrmModule } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { gatedQueueWorkerProvider } from '../../workers/gated-queue-worker.provider';
import {
  WEBHOOK_DELIVERY_DEFAULT_JOB_OPTIONS,
  WEBHOOK_DELIVERY_QUEUE,
} from '../../workers/webhook-delivery.constants';
import { WebhookDeliveryProcessor } from '../../workers/webhook-delivery.processor';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { WebhookDelivery } from './entities/webhook-delivery.entity';
import { WebhookEndpoint } from './entities/webhook-endpoint.entity';
import { WebhookDeliveryService } from './webhook-delivery.service';
import { WebhookEndpointsController } from './webhook-endpoints.controller';
import { WebhookEndpointsService } from './webhook-endpoints.service';

/**
 * Role-gated consumer (QUEUE_WORKERS_ENABLED) — the delivery worker only
 * attaches in processes that run the shared queue workers, so the recorder
 * container (same AppModule) doesn't drain webhook deliveries. The producer
 * side ({@link WebhookDeliveryService}) is unaffected.
 */
const webhookDeliveryProcessorProvider: Provider = gatedQueueWorkerProvider({
  processor: WebhookDeliveryProcessor,
  dependencies: [
    getRepositoryToken(WebhookDelivery),
    getRepositoryToken(WebhookEndpoint),
  ],
  create: (
    deliveryRepo: Repository<WebhookDelivery>,
    endpointRepo: Repository<WebhookEndpoint>,
  ) => new WebhookDeliveryProcessor(deliveryRepo, endpointRepo),
});

/**
 * Outbound-webhook module.
 *
 * Owns:
 *  - the `WebhookEndpoint` + `WebhookDelivery` entities;
 *  - the `/v1/webhook-endpoints` CRUD + operational surface
 *    ({@link WebhookEndpointsController} + {@link WebhookEndpointsService});
 *  - {@link WebhookDeliveryService} — the dispatch fan-out that turns an
 *    org event into a set of signed-HTTP delivery jobs;
 *  - {@link WebhookDeliveryProcessor} — the BullMQ consumer that signs +
 *    POSTs each delivery with bounded exponential-backoff retries.
 *
 * The `webhook-delivery` queue is registered here with its retry policy
 * ({@link WEBHOOK_DELIVERY_DEFAULT_JOB_OPTIONS}: 5 attempts, exponential
 * backoff). The global Bull connection is configured once in
 * `AppModule` — this module only owns the queue + worker.
 *
 * {@link WebhookDeliveryService} is exported so the event-source modules
 * (Screens, Organizations, Schedules) can call `dispatch()` alongside
 * their existing WebSocket emits. `AuthModule` and `OrganizationsModule`
 * are `forwardRef`-wrapped — they supply the controller's `JwtAuthGuard`,
 * `TenantGuard`, and `RolesGuard`.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([WebhookEndpoint, WebhookDelivery]),
    BullModule.registerQueue({
      name: WEBHOOK_DELIVERY_QUEUE,
      defaultJobOptions: WEBHOOK_DELIVERY_DEFAULT_JOB_OPTIONS,
    }),
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
  ],
  controllers: [WebhookEndpointsController],
  providers: [
    WebhookEndpointsService,
    WebhookDeliveryService,
    webhookDeliveryProcessorProvider,
  ],
  exports: [WebhookDeliveryService],
})
export class WebhooksModule {}
