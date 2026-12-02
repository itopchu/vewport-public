import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { LessThan, Repository } from 'typeorm';
import {
  WEBHOOK_DELIVERY_HISTORY_LIMIT,
  WEBHOOK_EVENT_DOCS,
  WebhookDeliveryStatus,
  WebhookEventType,
  type WebhookEventPayload,
} from '@vewport/shared-types';
import {
  WEBHOOK_DELIVERY_JOB_NAME,
  WEBHOOK_DELIVERY_QUEUE,
  type WebhookDeliveryJobData,
} from '../../workers/webhook-delivery.constants';
import { WebhookDelivery } from './entities/webhook-delivery.entity';
import { WebhookEndpoint } from './entities/webhook-endpoint.entity';
import { hashWebhookPayload } from './webhook-signature.util';

/**
 * Builds the canonical raw JSON body for a webhook delivery.
 *
 * Exported so the delivery worker can rebuild the EXACT same string it
 * signs and sends — the body must be serialised once and reused, never
 * re-serialised between signing and sending.
 *
 * The `deliveryId` is woven into the envelope so the body is unique per
 * delivery (no two deliveries ever share a payload hash) and the
 * receiver can correlate the body with the `X-Vewport-Delivery`
 * header.
 */
export function buildWebhookBody(
  deliveryId: string,
  organizationId: string,
  eventType: WebhookEventType,
  occurredAt: string,
  data: Record<string, unknown>,
): string {
  const payload: WebhookEventPayload = {
    event: eventType,
    deliveryId,
    organizationId,
    occurredAt,
    data,
  };
  return JSON.stringify(payload);
}

/**
 * Converts an org event into signed HTTP deliveries.
 *
 * `dispatch` is the single fan-out entry point: business code calls it
 * alongside the WebSocket emit for a transition. It is **best-effort** —
 * it must NEVER throw into the caller's business path. Every internal
 * failure is caught and logged; the triggering operation (a screen
 * flip, an invite, a schedule edit) always succeeds regardless of the
 * webhook subsystem's health.
 *
 * For each enabled endpoint subscribed to the fired event, `dispatch`:
 *  1. creates a `pending` `webhook_deliveries` row (the durable ledger);
 *  2. prunes that endpoint's history back to the retention cap;
 *  3. enqueues one BullMQ job carrying the delivery-row id.
 *
 * The actual HTTP POST + retry accounting is the worker's job — see
 * `WebhookDeliveryProcessor`.
 */
@Injectable()
export class WebhookDeliveryService {
  private readonly logger = new Logger(WebhookDeliveryService.name);

  constructor(
    @InjectRepository(WebhookEndpoint)
    private readonly endpointRepo: Repository<WebhookEndpoint>,
    @InjectRepository(WebhookDelivery)
    private readonly deliveryRepo: Repository<WebhookDelivery>,
    /**
     * Producer-side handle for the delivery worker. `@Optional()` so
     * unit tests that hand-construct the service (without a Bull
     * connection) still work without a stub. Production wiring
     * (`WebhooksModule`) always binds it; when unbound, `dispatch`
     * logs + skips so a missing queue never breaks the business path.
     */
    @Optional()
    @InjectQueue(WEBHOOK_DELIVERY_QUEUE)
    private readonly deliveryQueue: Queue<WebhookDeliveryJobData> | undefined =
      undefined,
  ) {}

  /**
   * Fan-out for a fired org event. Finds every enabled endpoint in
   * `orgId` subscribed to `eventType`, records a delivery row per
   * endpoint, and enqueues a delivery job each.
   *
   * Best-effort and async: this method never rejects. The caller may
   * `await` it (so logging is ordered) or fire-and-forget — either way
   * a failure here is contained.
   *
   * @returns the ids of the `webhook_deliveries` rows created. Empty
   *   when no endpoint subscribes — callers generally ignore this; it
   *   exists for tests + the synthetic-ping path.
   */
  async dispatch(
    orgId: string,
    eventType: WebhookEventType,
    data: Record<string, unknown>,
  ): Promise<string[]> {
    try {
      const endpoints = await this.findSubscribedEndpoints(orgId, eventType);
      if (endpoints.length === 0) {
        return [];
      }
      const occurredAt = new Date().toISOString();
      const deliveryIds: string[] = [];
      for (const endpoint of endpoints) {
        const id = await this.enqueueDelivery(
          endpoint,
          eventType,
          orgId,
          occurredAt,
          data,
        );
        if (id) {
          deliveryIds.push(id);
        }
      }
      this.logger.log(
        'Dispatched webhook event ' +
          eventType +
          ' to ' +
          String(deliveryIds.length) +
          ' endpoint(s) in org ' +
          orgId,
      );
      return deliveryIds;
    } catch (error: unknown) {
      // Catch-all: dispatch is best-effort and must never bubble into
      // the business operation that triggered the event.
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Webhook dispatch for event ' +
          eventType +
          ' in org ' +
          orgId +
          ' failed (event delivery skipped): ' +
          err.message,
        err.stack,
      );
      return [];
    }
  }

  /**
   * Delivers a test event to a single named endpoint, regardless of
   * its subscriptions. Backs the `POST /v1/webhook-endpoints/:id/test`
   * action so a user can verify their receiver.
   *
   * `eventType` defaults to {@link WebhookEventType.PING} (preserves
   * the legacy "send test" behaviour). Passing any other event kind
   * uses the representative `sampleData` from {@link WEBHOOK_EVENT_DOCS}
   * so the body shape matches what a real event of that kind would
   * carry — this lets integrators preview `screen.offline` /
   * `schedule.changed` handlers without waiting for a real trigger.
   *
   * The `endpointId` field of the `ping` sample is rewritten with the
   * targeted endpoint's id so receivers can correlate the body with
   * the request. Other event kinds use the catalog's sample verbatim.
   *
   * Unlike {@link dispatch}, this targets one endpoint the caller
   * has already loaded + tenant-checked, and returns the delivery id
   * so the controller can report it.
   */
  async sendTest(
    endpoint: WebhookEndpoint,
    eventType: WebhookEventType = WebhookEventType.PING,
  ): Promise<string> {
    const occurredAt = new Date().toISOString();
    const doc = WEBHOOK_EVENT_DOCS[eventType];
    const sampleData: Record<string, unknown> =
      eventType === WebhookEventType.PING
        ? {
            ...doc.sampleData,
            // Rewrite so the receiver sees the real targeted endpoint.
            endpointId: endpoint.id,
          }
        : { ...doc.sampleData };
    const id = await this.enqueueDelivery(
      endpoint,
      eventType,
      endpoint.organizationId,
      occurredAt,
      sampleData,
    );
    if (!id) {
      // enqueueDelivery only returns null on a caught internal failure;
      // surface a deterministic id-less signal to the caller.
      this.logger.warn(
        'Test webhook for endpoint ' + endpoint.id + ' could not be enqueued',
      );
      throw new Error('Failed to enqueue test webhook delivery');
    }
    this.logger.log(
      'Enqueued test (' +
        eventType +
        ') webhook delivery ' +
        id +
        ' for endpoint ' +
        endpoint.id,
    );
    return id;
  }

  /**
   * Every enabled endpoint in `orgId` whose `eventTypes` includes
   * `eventType`. The org filter is the tenant-isolation boundary; the
   * subscription filter is applied in memory because `event_types` is a
   * JSONB array (a small per-org set — at most
   * `WEBHOOK_ENDPOINT_MAX_PER_ORG` rows).
   */
  private async findSubscribedEndpoints(
    orgId: string,
    eventType: WebhookEventType,
  ): Promise<WebhookEndpoint[]> {
    const enabled = await this.endpointRepo.find({
      where: { organizationId: orgId, enabled: true },
    });
    return enabled.filter(
      (endpoint) =>
        Array.isArray(endpoint.eventTypes) &&
        endpoint.eventTypes.includes(eventType),
    );
  }

  /**
   * Creates the `pending` delivery row, prunes the endpoint's history,
   * and enqueues the job. Returns the new delivery id, or `null` if any
   * step failed (logged) — so a single bad endpoint never aborts the
   * whole fan-out.
   */
  private async enqueueDelivery(
    endpoint: WebhookEndpoint,
    eventType: WebhookEventType,
    orgId: string,
    occurredAt: string,
    data: Record<string, unknown>,
  ): Promise<string | null> {
    try {
      // Mint the delivery id up-front so it can be woven into the body
      // (making the payload — and thus its hash — unique per delivery).
      const deliveryId = randomUUID();
      const rawBody = buildWebhookBody(
        deliveryId,
        orgId,
        eventType,
        occurredAt,
        data,
      );
      const delivery = this.deliveryRepo.create({
        id: deliveryId,
        endpointId: endpoint.id,
        eventType,
        // Pin createdAt to the SAME instant woven into the signed body. The
        // retry worker rebuilds the body from the stored createdAt, so if we let
        // the DB stamp createdAt independently it could differ from `occurredAt`
        // by a millisecond — making the rebuilt body (and its HMAC signature)
        // irreproducible. Tying them guarantees a retry re-signs byte-for-byte.
        createdAt: new Date(occurredAt),
        payloadHash: hashWebhookPayload(rawBody),
        // Persist the event data block so a retry rebuilds a
        // byte-identical body (and thus a valid HMAC signature).
        eventData: data,
        status: WebhookDeliveryStatus.PENDING,
        responseStatus: null,
        attempts: 0,
        lastError: null,
        deliveredAt: null,
      });
      await this.deliveryRepo.save(delivery);

      // Keep the per-endpoint history bounded. Best-effort: a prune
      // failure must not abort the delivery itself.
      await this.pruneHistory(endpoint.id);

      if (!this.deliveryQueue) {
        // No Bull connection bound — record the row but log the skip so
        // the missing-infrastructure case is observable in tests.
        this.logger.warn(
          'Webhook delivery queue not bound; delivery ' +
            deliveryId +
            ' recorded but not enqueued',
        );
        return deliveryId;
      }
      await this.deliveryQueue.add(WEBHOOK_DELIVERY_JOB_NAME, { deliveryId });
      return deliveryId;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to enqueue webhook delivery for endpoint ' +
          endpoint.id +
          ' (event ' +
          eventType +
          '): ' +
          err.message,
        err.stack,
      );
      return null;
    }
  }

  /**
   * Drops delivery rows for `endpointId` beyond the most recent
   * {@link WEBHOOK_DELIVERY_HISTORY_LIMIT}. Runs on every insert so the
   * `webhook_deliveries` table stays bounded without a separate sweeper.
   * Best-effort: a prune failure is logged + swallowed.
   */
  private async pruneHistory(endpointId: string): Promise<void> {
    try {
      const total = await this.deliveryRepo.count({ where: { endpointId } });
      if (total <= WEBHOOK_DELIVERY_HISTORY_LIMIT) {
        return;
      }
      // Find the cutoff: the createdAt of the newest row that is still
      // *outside* the retention window, then delete everything at or
      // before it.
      const overflow = await this.deliveryRepo.find({
        where: { endpointId },
        order: { createdAt: 'DESC' },
        skip: WEBHOOK_DELIVERY_HISTORY_LIMIT,
        take: 1,
      });
      if (overflow.length === 0) {
        return;
      }
      const cutoff = overflow[0].createdAt;
      const result = await this.deliveryRepo.delete({
        endpointId,
        createdAt: LessThan(cutoff),
      });
      // The cutoff row itself plus anything strictly older are removed
      // by the LessThan; also remove the cutoff row explicitly so the
      // table lands exactly at the cap.
      await this.deliveryRepo
        .createQueryBuilder()
        .delete()
        .from(WebhookDelivery)
        .where('endpoint_id = :endpointId AND created_at = :cutoff', {
          endpointId,
          cutoff,
        })
        .execute();
      this.logger.debug(
        'Pruned ' +
          String((result.affected ?? 0) + 1) +
          ' old webhook delivery row(s) for endpoint ' +
          endpointId,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Webhook delivery history prune failed for endpoint ' +
          endpointId +
          ': ' +
          err.message,
      );
    }
  }

  /**
   * Lists the recent delivery log for an endpoint, newest-first, capped
   * at the retention limit. Tenant isolation is the caller's
   * responsibility — `WebhookEndpointsController` loads + org-checks the
   * endpoint before calling this.
   */
  async listDeliveries(endpointId: string): Promise<WebhookDelivery[]> {
    return this.deliveryRepo.find({
      where: { endpointId },
      order: { createdAt: 'DESC' },
      take: WEBHOOK_DELIVERY_HISTORY_LIMIT,
    });
  }
}
