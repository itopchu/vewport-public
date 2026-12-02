import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  ALERT_EXPIRY_JOB_NAME,
  ALERTS_QUEUE,
  type AlertExpiryJobData,
} from './alerts.constants';
import { IDLE_TUNED_WORKER_OPTIONS } from '../../workers/worker-tuning.constants';
import { AlertsService } from './alerts.service';

/**
 * P2 — Emergency Alert auto-restore CONSUMER.
 *
 * Drains the delayed `expire` job `AlertsService.broadcast` enqueues when
 * `autoRestore` is on. At the delay (`durationSec` after fire) it clears the
 * alert and restores prior content on every screen still holding it. Unlike the
 * screen-recorder / office-convert workers this is NOT dark — auto-restore must
 * always run, so the api process drains it (no env gate, no dedicated image).
 *
 * Idempotent: `AlertsService.clear` is a no-op for an alert already cleared
 * (e.g. an operator cleared it manually before the delay), so a late-firing job
 * does nothing harmful.
 */
@Processor(ALERTS_QUEUE, IDLE_TUNED_WORKER_OPTIONS)
export class AlertExpiryProcessor extends WorkerHost {
  private readonly logger = new Logger(AlertExpiryProcessor.name);

  constructor(private readonly alerts: AlertsService) {
    super();
  }

  async process(job: Job<AlertExpiryJobData>): Promise<void> {
    if (job.name !== ALERT_EXPIRY_JOB_NAME) {
      return;
    }
    const { orgId, alertId } = job.data;
    this.logger.log(
      'Auto-restoring alert ' + alertId + ' in org ' + orgId,
    );
    try {
      await this.alerts.expire(orgId, alertId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Auto-restore failed for alert ' + alertId + ': ' + err.message,
        err.stack,
      );
      throw err; // let BullMQ retry per the queue backoff policy
    }
  }
}
