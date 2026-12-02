/**
 * Idle-load tuning shared by EVERY BullMQ worker in the API.
 *
 * BullMQ v5 wakes an idle worker instantly through the queue's marker key
 * (`bzpopmin(keys.marker, blockTimeout)` — worker.js:439), and when delayed
 * jobs exist the block timeout is bounded by the next delayed-job timestamp
 * (`getBlockTimeout`), NOT by `drainDelay`. So raising `drainDelay` from the
 * 5s default to 60s cuts each idle worker's Redis round-trips ~12x without
 * slowing normal job pickup or delayed-job promotion. `stalledInterval`
 * (120s, up from the 30s default) only bounds how fast a job orphaned by a
 * CRASHED worker is re-queued — a 2-minute recovery window is fine for every
 * queue in this fleet and quarters the idle `evalsha` stall-check load.
 */

/** BullMQ `drainDelay` — SECONDS the idle bzpopmin blocks per round-trip. */
export const WORKER_DRAIN_DELAY_SECONDS = 60;

/** BullMQ `stalledInterval` — MILLISECONDS between stalled-job checks. */
export const WORKER_STALLED_INTERVAL_MS = 120_000;

/**
 * Second argument for every `@Processor(QUEUE, …)` decorator in the API.
 * Merged by @nestjs/bullmq into the Worker options at attach time.
 */
export const IDLE_TUNED_WORKER_OPTIONS = {
  drainDelay: WORKER_DRAIN_DELAY_SECONDS,
  stalledInterval: WORKER_STALLED_INTERVAL_MS,
} as const;
