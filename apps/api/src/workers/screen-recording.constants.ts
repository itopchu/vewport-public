/**
 * Screen-capture recordings (SA-16 / ST-11) — BullMQ wiring for the
 * headless screen-recorder worker.
 *
 * The producer is `ScreensService.startScreenRecording()`, triggered by
 * `POST /v1/screens/:id/recordings`. It mints a short-lived recorder token,
 * calls `PreviewRecordingsService.createScreenCapturePending` to
 * reserve the storage slot + presigned PUT URL, and enqueues one `capture`
 * job here.
 *
 * The consumer (Stage 3 — NOT built in this stage) launches headless
 * Chromium, navigates to `playerUrl` carrying `recorderToken`, records for
 * `durationMs` via CDP screencast → ffmpeg → `.webm`, PUTs the blob to the
 * recording's presigned upload URL, and calls the existing
 * `PreviewRecordingsService.finalize()` — at which point the reused
 * thumbnail + HLS + retention pipeline runs unchanged.
 *
 * Retry policy: a headless render is expensive and a half-recorded screen is
 * not worth re-running blindly, so a single attempt is the default. The
 * processor marks the recording `failed` on exhaustion (Stage 3).
 */
export const SCREEN_RECORDING_QUEUE = 'screen-recording';

/** Job name on the queue. Single name today; reserved for future variants. */
export const SCREEN_RECORDING_JOB_NAME = 'capture';

/**
 * Wire-format payload sent on every `capture` job.
 *
 *  - `recordingId`  — the `live_preview_recordings` row reserved by
 *    `createPending`; the worker finalizes THIS row.
 *  - `orgId`        — tenant scope for the row update + presign.
 *  - `screenId`     — the screen being recorded (its resolved content is
 *    what the headless page renders).
 *  - `durationMs`   — how long to record, already clamped to plan limits at
 *    enqueue time.
 *  - `recorderToken`— the short-lived, single-purpose recorder grant the
 *    headless page presents so the player content path authenticates
 *    WITHOUT a real device pairing token (see RecorderTokenService).
 *  - `playerUrl`    — the fully-formed kiosk URL the worker navigates to
 *    (player origin + screen slug + `?recorderToken=…`).
 *  - `width` / `height` — the headless viewport, set to the screen's
 *    `resolutionW` / `resolutionH` so the capture matches the real display.
 */
export interface ScreenRecordingJobData {
  recordingId: string;
  orgId: string;
  screenId: string;
  durationMs: number;
  recorderToken: string;
  playerUrl: string;
  width: number;
  height: number;
}

/**
 * Default job options applied at queue registration time. A single attempt
 * (an expensive headless render is not retried blindly) with generous
 * retained-job caps so a failed capture stays inspectable.
 */
export const SCREEN_RECORDING_DEFAULT_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: { age: 86_400, count: 100 },
  removeOnFail: { age: 7 * 86_400, count: 500 },
} as const;

/**
 * Allowed recording durations (seconds), surfaced to the UI as the duration
 * picker and used to clamp the trigger endpoint. The hard ceiling caps a
 * single headless render so a runaway request cannot pin a worker.
 */
export const SCREEN_RECORDING_DURATION_OPTIONS_SEC: readonly number[] = [
  15, 30, 60, 300,
];

export const SCREEN_RECORDING_MIN_DURATION_SEC = 5;
export const SCREEN_RECORDING_MAX_DURATION_SEC = 300;
