import { Processor, WorkerHost } from '@nestjs/bullmq';
import { BadRequestException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Job } from 'bullmq';
import { Repository } from 'typeorm';
import {
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_DELIVERY_MAX_ATTEMPTS,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WebhookDeliveryStatus,
} from '@vewport/shared-types';
import { WebhookDelivery } from '../modules/webhooks/entities/webhook-delivery.entity';
import { WebhookEndpoint } from '../modules/webhooks/entities/webhook-endpoint.entity';
import { buildWebhookBody } from '../modules/webhooks/webhook-delivery.service';
import { computeWebhookSignature } from '../modules/webhooks/webhook-signature.util';
import { isPublicUrl } from '../modules/widgets/util/is-public-url';
import { resolvePublicAddress } from '../common/net/resolve-public-address.util';
import { pinnedFetch } from '../common/net/pinned-fetch.util';
import {
  WEBHOOK_DELIVERY_QUEUE,
  WEBHOOK_DELIVERY_REQUEST_TIMEOUT_MS,
  type WebhookDeliveryJobData,
} from './webhook-delivery.constants';
import { IDLE_TUNED_WORKER_OPTIONS } from './worker-tuning.constants';

/**
 * Outcome of one HTTP POST attempt — used to decide success vs. retry
 * and to stamp the `webhook_deliveries` row.
 */
interface AttemptOutcome {
  ok: boolean;
  /** HTTP status, or null when no response was received (network/timeout). */
  responseStatus: number | null;
  /** Human-readable failure reason, or null on success. */
  error: string | null;
}

/**
 * BullMQ consumer for the outbound-webhook delivery queue.
 *
 * For each job it:
 *   1. Reloads the `webhook_deliveries` row + its `webhook_endpoint`
 *      (a stale job whose row/endpoint was deleted is a silent no-op).
 *   2. Rebuilds the EXACT raw JSON body the producer hashed — the body
 *      is serialised once, signed, and sent unchanged.
 *   3. Computes `X-Vewport-Signature: sha256=<hmac>` over that raw
 *      string with the endpoint's secret, adds `X-Vewport-Event`
 *      and `X-Vewport-Delivery` headers, and `POST`s with a
 *      bounded timeout.
 *   4. Records the attempt on the row: `attempts` is set to the real
 *      attempt count, `responseStatus` / `lastError` are stamped, and
 *      `status` flips to `succeeded` (2xx) or — once the attempt budget
 *      is exhausted — `failed`.
 *
 * Retry policy is BullMQ's: the queue is registered with
 * `attempts: WEBHOOK_DELIVERY_MAX_ATTEMPTS` and an exponential backoff.
 * On a non-2xx or network error the processor THROWS, which tells
 * BullMQ to re-enqueue the job for the next attempt; on the final
 * attempt it stamps `failed` and still throws so BullMQ records the job
 * as failed. A 2xx resolves the job normally.
 */
@Processor(WEBHOOK_DELIVERY_QUEUE, IDLE_TUNED_WORKER_OPTIONS)
export class WebhookDeliveryProcessor extends WorkerHost {
  private readonly logger = new Logger(WebhookDeliveryProcessor.name);

  constructor(
    @InjectRepository(WebhookDelivery)
    private readonly deliveryRepo: Repository<WebhookDelivery>,
    @InjectRepository(WebhookEndpoint)
    private readonly endpointRepo: Repository<WebhookEndpoint>,
  ) {
    super();
  }

  async process(job: Job<WebhookDeliveryJobData>): Promise<void> {
    const { deliveryId } = job.data;
    // BullMQ's `attemptsMade` is 0 on the first run, 1 on the second…
    // The human-facing attempt number is therefore attemptsMade + 1.
    const attemptNumber = job.attemptsMade + 1;
    const isFinalAttempt = attemptNumber >= WEBHOOK_DELIVERY_MAX_ATTEMPTS;

    this.logger.log(
      'Delivering webhook ' +
        deliveryId +
        ' (attempt ' +
        String(attemptNumber) +
        '/' +
        String(WEBHOOK_DELIVERY_MAX_ATTEMPTS) +
        ')',
    );

    // Step 1 — reload the delivery row. A missing row means the
    // endpoint (and its cascade) was deleted between enqueue + dequeue;
    // that is a silent no-op, not an error.
    const delivery = await this.deliveryRepo.findOne({
      where: { id: deliveryId },
    });
    if (!delivery) {
      this.logger.warn(
        'Webhook delivery ' + deliveryId + ' not found; dropping job',
      );
      return;
    }
    if (delivery.status === WebhookDeliveryStatus.SUCCEEDED) {
      // Defensive: a duplicate job for an already-succeeded delivery.
      this.logger.warn(
        'Webhook delivery ' + deliveryId + ' already succeeded; dropping job',
      );
      return;
    }

    const endpoint = await this.endpointRepo.findOne({
      where: { id: delivery.endpointId },
    });
    if (!endpoint) {
      this.logger.warn(
        'Webhook endpoint ' +
          delivery.endpointId +
          ' for delivery ' +
          deliveryId +
          ' not found; dropping job',
      );
      return;
    }

    // Step 2 — rebuild the EXACT body the producer hashed. Every input
    // is taken from the persisted row: the delivery id, org id, event,
    // `createdAt` (the canonical `occurredAt`), and the stored
    // `eventData` block. The body is therefore byte-identical to the
    // one the producer hashed — and identical on every retry, so the
    // HMAC signature stays valid.
    const rawBody = buildWebhookBody(
      delivery.id,
      endpoint.organizationId,
      delivery.eventType,
      delivery.createdAt.toISOString(),
      delivery.eventData ?? {},
    );

    // Step 3 — sign + POST.
    const outcome = await this.attemptDelivery(endpoint, delivery, rawBody);

    // Step 4 — record the attempt on the row.
    await this.recordAttempt(delivery, attemptNumber, isFinalAttempt, outcome);

    if (outcome.ok) {
      this.logger.log(
        'Webhook delivery ' +
          deliveryId +
          ' succeeded (HTTP ' +
          String(outcome.responseStatus) +
          ', attempt ' +
          String(attemptNumber) +
          ')',
      );
      return;
    }

    // Non-2xx / network error → throw so BullMQ retries (or, on the
    // final attempt, records the job as failed). The row is already
    // stamped `failed` above when this was the last attempt.
    const reason =
      'Webhook delivery ' +
      deliveryId +
      ' attempt ' +
      String(attemptNumber) +
      ' failed: ' +
      (outcome.error ?? 'unknown error');
    if (isFinalAttempt) {
      this.logger.error(reason + ' — attempt budget exhausted');
    } else {
      this.logger.warn(reason + ' — will retry');
    }
    throw new Error(reason);
  }

  /**
   * Performs a single HTTP POST. Never throws — translates every
   * outcome (2xx, non-2xx, network error, timeout) into an
   * {@link AttemptOutcome} so the caller owns the retry decision.
   */
  private async attemptDelivery(
    endpoint: WebhookEndpoint,
    delivery: WebhookDelivery,
    rawBody: string,
  ): Promise<AttemptOutcome> {
    if (!isPublicUrl(endpoint.url)) {
      this.logger.warn('Refusing webhook ' + delivery.id + ': destination failed the public URL gate');
      return { ok: false, responseStatus: null, error: 'Blocked: destination URL is not a public http(s) host' };
    }

    // The existing request deadline includes DNS. Resolving then discarding the
    // checked address would reopen the resolve/connect rebinding race.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), WEBHOOK_DELIVERY_REQUEST_TIMEOUT_MS);
    let response: Response | undefined;
    try {
      const address = await resolvePublicAddress(endpoint.url, controller.signal);
      const signature = computeWebhookSignature(rawBody, endpoint.secret);
      response = await pinnedFetch(endpoint.url, {
        method: 'POST', redirect: 'manual',
        headers: {
          'Content-Type': 'application/json', 'User-Agent': 'Vewport-Webhook/1.0',
          [WEBHOOK_SIGNATURE_HEADER]: signature,
          [WEBHOOK_EVENT_HEADER]: delivery.eventType,
          [WEBHOOK_DELIVERY_HEADER]: delivery.id,
        },
        body: rawBody, signal: controller.signal,
      }, address);
      if (response.status >= 200 && response.status < 300) {
        return { ok: true, responseStatus: response.status, error: null };
      }
      // Unlike content GETs, webhook POSTs never follow any redirect. Preserve
      // the observed status and ordinary bounded BullMQ retry policy.
      if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        return { ok: false, responseStatus: response.status,
          error: 'Receiver attempted a redirect, which is not followed for webhook delivery' };
      }
      return { ok: false, responseStatus: response.status, error: 'Receiver returned HTTP ' + String(response.status) };
    } catch (error: unknown) {
      const isAbort = controller.signal.aborted || (error instanceof Error && error.name === 'AbortError');
      if (!isAbort && error instanceof BadRequestException) {
        this.logger.warn('Webhook ' + delivery.id + ' refused by public-address validation');
        return { ok: false, responseStatus: null, error: 'Blocked: destination resolves to a private/internal address' };
      }
      // Native errors can include signed URLs, credentials, resolver/receiver text
      // or request bodies. Do not store them in customer-readable lastError/logs.
      this.logger.error('Webhook ' + delivery.id + ' transfer did not confirm delivery', new Error('Sanitized outbound transport failure').stack);
      return { ok: false, responseStatus: null, error: isAbort
        ? 'Request timed out after ' + String(WEBHOOK_DELIVERY_REQUEST_TIMEOUT_MS) + 'ms'
        : 'Network request failed' };
    } finally {
      // Delivery uses status only: never retain or buffer an arbitrary receiver body.
      try { await response?.body?.cancel(); }
      catch { this.logger.error('Webhook response cancellation failed', new Error('Sanitized response cancellation failure').stack); }
      controller.abort(); clearTimeout(timeout);
    }
  }

  /**
   * Persists the result of one attempt onto the delivery row.
   *
   * `attempts` is always set to the real attempt number. `status`
   * becomes `succeeded` on a 2xx, `failed` once the final attempt is
   * exhausted, and otherwise stays `pending` (a retry is still
   * scheduled). The update is best-effort: a DB failure here is logged
   * but never masks the delivery outcome.
   */
  private async recordAttempt(
    delivery: WebhookDelivery,
    attemptNumber: number,
    isFinalAttempt: boolean,
    outcome: AttemptOutcome,
  ): Promise<void> {
    const nextStatus: WebhookDeliveryStatus = outcome.ok
      ? WebhookDeliveryStatus.SUCCEEDED
      : isFinalAttempt
        ? WebhookDeliveryStatus.FAILED
        : WebhookDeliveryStatus.PENDING;

    try {
      await this.deliveryRepo.update(
        { id: delivery.id },
        {
          attempts: attemptNumber,
          responseStatus: outcome.responseStatus,
          lastError: outcome.ok ? null : outcome.error,
          status: nextStatus,
          deliveredAt: outcome.ok ? new Date() : null,
        },
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to record attempt ' +
          String(attemptNumber) +
          ' for webhook delivery ' +
          delivery.id +
          ': ' +
          err.message,
      );
    }
  }
}
