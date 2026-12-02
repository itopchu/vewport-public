/**
 * P2 — BullMQ wiring for the Emergency Alert auto-restore.
 *
 * When a broadcast is fired with `autoRestore` on, `AlertsService.broadcast`
 * enqueues ONE delayed `expire` job here with `delay = durationSec * 1000` and
 * a DETERMINISTIC job id (`alert-expiry:<alertId>`) so a manual early clear can
 * cancel it (`queue.remove(jobId)`). The always-on `AlertExpiryProcessor`
 * (registered in AlertsModule, drained by the api process) fires at the delay
 * and calls `AlertsService.expire`, which clears every screen still pointing at
 * the alert — the resolver then restores each screen's underlying content (the
 * override sits OUTSIDE the content mutex, so there is nothing to snapshot).
 *
 * Unlike the screen-recorder / office-convert queues this consumer is NOT dark:
 * auto-restore must always run, so the processor has no env gate.
 */
export const ALERTS_QUEUE = 'alert-expiry';

/** Job name on the queue. */
export const ALERT_EXPIRY_JOB_NAME = 'expire';

/** Wire payload for the delayed auto-restore job. */
export interface AlertExpiryJobData {
  orgId: string;
  alertId: string;
}

/**
 * Default job options at queue registration. A few attempts with a short
 * exponential backoff: if Redis/Postgres blips at fire time the restore is
 * retried (a stuck alert is worse than a retry), and retained caps keep a
 * failed restore inspectable.
 */
export const ALERT_EXPIRY_DEFAULT_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 86_400, count: 100 },
  removeOnFail: { age: 7 * 86_400, count: 500 },
} as const;

/**
 * Deterministic job id so a manual clear can cancel the pending auto-restore.
 * NOTE: a BullMQ custom job id MUST NOT contain a colon (`:`) — it crashes
 * `queue.add` ("Custom Id cannot contain :"). Use a hyphen separator.
 */
export function alertExpiryJobId(alertId: string): string {
  return 'alert-expiry-' + alertId;
}
