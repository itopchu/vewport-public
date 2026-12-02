import {
  forwardRef,
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ScreenStatus, WebhookEventType } from '@vewport/shared-types';
import { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../../config/app.config';
import { WebhookDeliveryService } from '../../webhooks/webhook-delivery.service';
import { ScreensService } from '../screens.service';
import { ScreensGateway } from './screens.gateway';

/**
 * Periodic scan that flips `online` screens to `offline` once their last
 * heartbeat is older than the grace threshold (Decision #48). The scan runs
 * on every API instance but is idempotent — a second instance finding the
 * same stale row simply re-sets the already-offline status. Since perf 3.2
 * each tick additionally runs under the shared {@link SweepCoordinatorService}
 * leader lock, so normally only ONE replica performs the scan; idempotency
 * remains the safety net for the lock's fail-open path (Redis down).
 *
 * BullMQ was considered (the Phase 2 plan's preferred transport) but not
 * adopted here: no BullMQ queues or workers exist elsewhere in the API yet,
 * and a module-level setInterval survives process restart exactly like a
 * repeating Bull job — the interval is re-established on each boot and the
 * scan itself carries no state. Migrating to BullMQ is a one-file swap if
 * we later gain multiple background jobs that justify a shared worker pool.
 */
@Injectable()
export class OfflineGraceService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(OfflineGraceService.name);
  private readonly graceMs: number;
  private readonly intervalMs: number;
  private readonly schedulersEnabled: boolean;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly screens: ScreensService,
    @Inject(forwardRef(() => ScreensGateway))
    private readonly gateway: ScreensGateway,
    config: ConfigService<EnvConfig, true>,
    private readonly sweeps: SweepCoordinatorService,
    /**
     * Outbound-webhook fan-out. `@Optional()` so the screens module
     * still constructs in environments / tests where `WebhooksModule`
     * is absent — when unbound, the offline event simply isn't
     * delivered as a webhook (the WS broadcast is unaffected).
     */
    @Optional()
    private readonly webhooks: WebhookDeliveryService | undefined = undefined,
  ) {
    this.graceMs = config.get('OFFLINE_GRACE_MS', { infer: true });
    this.intervalMs = config.get('OFFLINE_GRACE_INTERVAL_MS', { infer: true });
    this.schedulersEnabled = config.get('BACKGROUND_SCHEDULERS_ENABLED', {
      infer: true,
    });
  }

  onModuleInit(): void {
    // Role gating (idle-load reduction, 2026-07-21): the sweep is idempotent
    // across instances, so only scheduler-owning processes need to run it.
    if (!this.schedulersEnabled) {
      this.logger.log(
        'Offline-grace sweep not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    this.timer = setInterval(() => {
      // Cross-replica dedupe (perf 3.2): only the leader-lock winner runs
      // this tick; siblings skip silently. Redis down → fail-open (all run).
      this.sweeps
        .withLeaderLock('offline-grace', this.intervalMs, () => this.tick())
        .catch((error: unknown) => {
          const err = error instanceof Error ? error : new Error(String(error));
          this.logger.error(
            'Offline-grace sweep failed: ' + err.message,
            err.stack,
          );
        });
    }, this.intervalMs);
    this.timer.unref?.();
    this.logger.log(
      'Offline-grace sweep armed (interval=' +
        String(this.intervalMs) +
        'ms, grace=' +
        String(this.graceMs) +
        'ms)',
    );
  }

  onApplicationShutdown(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      const threshold = new Date(Date.now() - this.graceMs);
      const flipped = await this.screens.markOfflineStale(threshold);
      for (const screen of flipped) {
        this.gateway.emitStatus(screen.organizationId, {
          screenId: screen.id,
          status: ScreenStatus.OFFLINE,
          lastSeenAt: screen.lastSeenAt ? screen.lastSeenAt.toISOString() : null,
        });
        // Best-effort outbound-webhook fan-out alongside the WS emit.
        // `dispatch` never throws — a webhook failure must not abort
        // the sweep or affect the remaining flipped screens.
        if (this.webhooks) {
          void this.webhooks.dispatch(
            screen.organizationId,
            WebhookEventType.SCREEN_OFFLINE,
            {
              screenId: screen.id,
              screenName: screen.name,
              lastSeenAt: screen.lastSeenAt
                ? screen.lastSeenAt.toISOString()
                : null,
            },
          );
        }
      }
    } finally {
      this.running = false;
    }
  }
}
