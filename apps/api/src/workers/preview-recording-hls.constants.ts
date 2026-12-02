/**
 * Session 8.1 Track A — BullMQ wiring for the live-preview recording
 * HLS transcode worker.
 *
 * The producer is `PreviewRecordingsService.finalize()`, which enqueues
 * a single `transcode` job once the row flips to `'ready'` (next to the
 * existing 8.0 thumbnail enqueue). The consumer is
 * `PreviewRecordingHlsProcessor`, which downloads the webm, runs an
 * ffmpeg ladder transcode at 480p / 720p / 1080p, uploads the master +
 * variant manifests + `.ts` segments to
 * `recordings/<orgId>/<recordingId>/hls/`, and patches the row's
 * `hls_manifest_key` + `transcode_status`.
 *
 * Retry policy: long transcodes are expensive, but a transient S3 /
 * Redis blip is worth one retry. We use 2 attempts with a 60s
 * exponential backoff so a flaked job re-runs once a minute later.
 * After both attempts, the worker stamps `transcode_status='failed'`
 * and stops — the recording remains viewable as raw webm.
 */
export const PREVIEW_RECORDING_HLS_QUEUE = 'preview-recording-hls';

/**
 * Wire-format payload sent on every `transcode` job. The recording id
 * is the only authoritative key; `organizationId` is included so the
 * worker can scope the row update without an extra round-trip, and
 * `storageKey` is forwarded verbatim so the worker need not re-fetch
 * the row before the (expensive) S3 download.
 */
export interface PreviewRecordingHlsJobData {
  recordingId: string;
  organizationId: string;
  /** Bucket-relative key of the source webm (e.g. `recordings/<orgId>/<id>.webm`). */
  storageKey: string;
}

/** Job name on the queue. Single name today; reserved for future variants. */
export const PREVIEW_RECORDING_HLS_JOB_NAME = 'transcode';

/**
 * Default job options applied at queue registration time. Mirrors the
 * `attempts: 2, backoff: exponential 60s` strategy required by the
 * Phase 8.1 Track A spec — transcodes are expensive so retries are
 * conservative, but a transient blip is worth one re-run.
 */
export const PREVIEW_RECORDING_HLS_DEFAULT_JOB_OPTIONS = {
  attempts: 2,
  backoff: { type: 'exponential' as const, delay: 60_000 },
  removeOnComplete: { age: 86_400, count: 100 },
  removeOnFail: { age: 7 * 86_400, count: 500 },
} as const;

/**
 * Bitrate ladder rungs the worker authors. Mirrors the
 * `media.processor.ts` ladder for parity (so a CDN cache config can
 * treat both pipelines identically), trimmed to the three rungs the
 * Phase 8.1 Track A spec calls out: 480p / 720p / 1080p.
 *
 * Codec strings follow RFC 6381 — the format `#EXT-X-STREAM-INF`
 * requires for `CODECS=`. `bps` is bits/sec; the bitrate-cap fields
 * (`-maxrate`, `-bufsize`) derive from this number at ffmpeg-time.
 */
export interface PreviewRecordingHlsRung {
  readonly h: number;
  readonly bps: number;
  readonly codec: string;
}

export const PREVIEW_RECORDING_HLS_LADDER: ReadonlyArray<PreviewRecordingHlsRung> = [
  { h: 1080, bps: 5_000_000, codec: 'avc1.640028' }, // High profile — 1080p
  { h: 720, bps: 2_500_000, codec: 'avc1.4d401f' },  // Main profile  — 720p
  { h: 480, bps: 800_000, codec: 'avc1.42e01e' },    // Baseline      — 480p
] as const;

/**
 * S3-key prefix every output is uploaded under, parameterised by org
 * id + recording id. Stable, addressable, mirrors the `transcoded/`
 * convention used by `media.processor.ts` but lives under
 * `recordings/` so a single bucket sweep can reap all recording
 * artefacts at once.
 */
export function previewRecordingHlsPrefix(
  orgId: string,
  recordingId: string,
): string {
  return 'recordings/' + orgId + '/' + recordingId + '/hls/';
}

/** Fully-qualified bucket key of the master.m3u8 for a recording. */
export function previewRecordingHlsMasterKey(
  orgId: string,
  recordingId: string,
): string {
  return previewRecordingHlsPrefix(orgId, recordingId) + 'master.m3u8';
}
