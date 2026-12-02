import { WEBHOOK_DELIVERY_MAX_ATTEMPTS } from '@vewport/shared-types';

/**
 * BullMQ wiring for the outbound-webhook delivery worker.
 *
 * The producer is {@link WebhookDeliveryService.dispatch}, which — for
 * every enabled endpoint subscribed to a fired event — creates a
 * `pending` `webhook_deliveries` row and enqueues one job carrying that
 * row's id. The consumer is `WebhookDeliveryProcessor`, which loads the
 * row + endpoint, builds the JSON body, computes the HMAC signature,
 * `POST`s with a timeout, and patches the row on every attempt.
 *
 * Retry policy: a webhook receiver can be transiently down, so a failed
 * delivery is worth retrying — but the fan-out must stay bounded. We use
 * {@link WEBHOOK_DELIVERY_MAX_ATTEMPTS} attempts with a 5s exponential
 * backoff (5s, 10s, 20s, 40s between the 5 attempts). The processor
 * stamps `status='failed'` once the final attempt is exhausted.
 */
export const WEBHOOK_DELIVERY_QUEUE = 'webhook-delivery';

/** Job name on the queue. Single name today; reserved for future variants. */
export const WEBHOOK_DELIVERY_JOB_NAME = 'deliver';

/**
 * Wire-format payload of a delivery job. Only the `deliveryId` is
 * authoritative — the worker reloads the `webhook_deliveries` row and
 * its endpoint from the DB so it always signs with the current secret
 * and never carries the secret across the queue.
 */
export interface WebhookDeliveryJobData {
  /** Id of the `webhook_deliveries` row this job delivers. */
  deliveryId: string;
}

/**
 * Per-request HTTP timeout (ms) for the outbound `POST`. A slow or
 * hanging receiver must not pin a worker — the `AbortController`
 * aborts the fetch and the attempt is recorded as a failure.
 */
export const WEBHOOK_DELIVERY_REQUEST_TIMEOUT_MS = 10_000;

/**
 * Default BullMQ job options applied at queue-registration time.
 *
 * `attempts` is the full attempt budget (initial + retries);
 * `backoff` is exponential from a 5s base. `removeOnComplete` /
 * `removeOnFail` keep Redis bounded — the durable delivery history
 * lives in `webhook_deliveries`, not in the Bull job store.
 */
export const WEBHOOK_DELIVERY_DEFAULT_JOB_OPTIONS = {
  attempts: WEBHOOK_DELIVERY_MAX_ATTEMPTS,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: { age: 86_400, count: 200 },
  removeOnFail: { age: 7 * 86_400, count: 500 },
} as const;
