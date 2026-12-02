'use client';

import { uploadRecordingBlob } from '@/lib/recordings-api';

/**
 * Session 7.2 Track A — Local preview recording.
 *
 * Wraps the platform `MediaRecorder` with MIME-type negotiation, idempotent
 * start/stop, and a state machine the React layer can subscribe to. The
 * recorder reads the SAME `MediaStream` the WebRTC peers consume — we do
 * NOT call `canvas.captureStream(...)` a second time, because each call
 * spins up an independent encoder pipeline and the GPU/CPU cost is not
 * trivial on 4K canvases.
 *
 * The class never throws. Every error path (no MIME supported, recorder
 * construction failure, stream without tracks) transitions back to
 * `'idle'` and emits a console warning so the modal stays usable.
 *
 * Session 7.4 Track A — optional upload-on-stop integration. When
 * `opts.uploadTo` is supplied, the assembled webm blob is PUT to the
 * presigned S3/MinIO URL right after `onStop` runs; progress is
 * reported through `opts.onUploadProgress` and terminal events through
 * `opts.uploadTo.onUploaded` / `onError`. The local-download path
 * (delivered via `onStop`) stays intact regardless — even an upload
 * failure leaves the user with the local webm.
 */

/**
 * Lifecycle states for the recorder.
 *
 * Transitions:
 *   idle       → recording  (start() invoked, MediaRecorder constructed)
 *   recording  → stopping   (stop() invoked — onstop has not yet fired)
 *   stopping   → idle       (recorder.onstop fired, blob delivered)
 *   any        → idle       (construction failure / missing MIME)
 */
export type RecorderState = 'idle' | 'recording' | 'stopping';

export interface PreviewRecorderOptions {
  /**
   * The `MediaStream` to record. Should be the SAME stream fed to
   * the live-preview WebRTC peers (`LivePreviewClient.getCapturedStream()`).
   */
  stream: MediaStream;
  /**
   * Optional MIME override. When supplied AND supported by the browser,
   * the recorder uses it verbatim. Mostly intended for tests.
   */
  mimeType?: string;
  /**
   * Fired once when recording stops, with the assembled blob. The
   * blob's `type` matches the negotiated MIME type when one was
   * available.
   */
  onStop: (blob: Blob) => void;
  /** Optional state-change observer. Fires only on actual transitions. */
  onStateChange?: (state: RecorderState) => void;
  /**
   * Session 7.4 Track A — fires throughout the upload-on-stop PUT. Only
   * invoked when `uploadTo` is also supplied; otherwise the recorder
   * never touches the network.
   */
  onUploadProgress?: (loaded: number, total: number) => void;
  /**
   * Session 7.4 Track A — when supplied, the assembled blob is PUT to
   * `url` right after `onStop` runs. The recorder never blocks the
   * `onStop` callback on the upload, so the local-download path stays
   * snappy even on slow networks. Resolution / rejection is surfaced
   * through `onUploaded` / `onError`.
   */
  uploadTo?: {
    /**
     * Presigned S3/MinIO PUT URL handed back from
     * `POST /v1/preview-recordings`.
     */
    url: string;
    /** Fired exactly once after the PUT resolves with a 2xx status. */
    onUploaded?: () => void;
    /**
     * Fired on any rejection from the PUT — non-2xx, network error,
     * or abort. The error is always a real `Error` instance.
     */
    onError?: (err: Error) => void;
  };
}

/**
 * Candidate MIME types in preference order. VP9 is preferred for
 * better compression, with VP8 and the generic `video/webm` as
 * fallbacks. Browsers without webm support (none of our targets) fall
 * through to the empty-string branch which lets the platform pick.
 */
const CANDIDATE_MIME_TYPES: ReadonlyArray<string> = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

/**
 * One-second chunks: small enough to keep blob memory pressure low for
 * long recordings, large enough that the dataavailable callback isn't
 * called too aggressively.
 */
const TIMESLICE_MS = 1_000;

/**
 * Resolve a working MIME type. Returns the override when supported,
 * otherwise the first candidate the browser claims to support, or an
 * empty string (the browser will pick its default) as a last resort.
 */
function pickMimeType(override?: string): string {
  if (typeof MediaRecorder === 'undefined') return '';
  if (override && MediaRecorder.isTypeSupported(override)) {
    return override;
  }
  for (const candidate of CANDIDATE_MIME_TYPES) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return '';
}

export class PreviewRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private state: RecorderState = 'idle';
  private startedAt: number | null = null;
  private mimeTypeUsed: string | null = null;

  constructor(private readonly opts: PreviewRecorderOptions) {}

  /**
   * Begin recording. Idempotent: when the recorder is already
   * `'recording'` or `'stopping'`, the call is a no-op so a flaky UI
   * click can't double-construct the underlying `MediaRecorder`.
   *
   * Construction failures (unsupported MIME type, runtime exception)
   * leave the recorder in `'idle'` and log a warning — the caller's
   * `onStateChange` observer never sees `'recording'`, so the UI
   * stays in its pre-record state.
   */
  start(): void {
    if (this.state === 'recording' || this.state === 'stopping') {
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      // eslint-disable-next-line no-console
      console.warn(
        '[preview-recorder] MediaRecorder is unavailable in this environment',
      );
      return;
    }

    const mimeType = pickMimeType(this.opts.mimeType);
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(
        this.opts.stream,
        mimeType.length > 0 ? { mimeType } : undefined,
      );
    } catch (error: unknown) {
      // eslint-disable-next-line no-console
      console.warn(
        '[preview-recorder] failed to construct MediaRecorder: ' +
          (error instanceof Error ? error.message : String(error)),
      );
      this.setState('idle');
      return;
    }

    this.chunks = [];
    this.mimeTypeUsed = mimeType.length > 0 ? mimeType : null;
    this.recorder = recorder;

    recorder.ondataavailable = (event: BlobEvent): void => {
      if (event.data && event.data.size > 0) {
        this.chunks.push(event.data);
      }
    };
    recorder.onstop = (): void => {
      const type = this.mimeTypeUsed;
      const blob = new Blob(
        this.chunks,
        type !== null ? { type } : undefined,
      );
      this.chunks = [];
      this.recorder = null;
      this.startedAt = null;
      this.setState('idle');
      try {
        this.opts.onStop(blob);
      } catch (error: unknown) {
        // eslint-disable-next-line no-console
        console.warn(
          '[preview-recorder] onStop callback threw: ' +
            (error instanceof Error ? error.message : String(error)),
        );
      }
      // Session 7.4 Track A — upload-on-stop. Runs AFTER the local
      // `onStop` callback so the user's download/preview path is
      // never blocked on the network round-trip. Errors are routed
      // back through `onError` instead of bubbling.
      this.runUpload(blob);
    };
    recorder.onerror = (event: Event): void => {
      // eslint-disable-next-line no-console
      console.warn('[preview-recorder] MediaRecorder error', event);
    };

    try {
      recorder.start(TIMESLICE_MS);
    } catch (error: unknown) {
      // eslint-disable-next-line no-console
      console.warn(
        '[preview-recorder] failed to start MediaRecorder: ' +
          (error instanceof Error ? error.message : String(error)),
      );
      this.recorder = null;
      this.chunks = [];
      this.mimeTypeUsed = null;
      this.setState('idle');
      return;
    }

    this.startedAt = Date.now();
    this.setState('recording');
  }

  /**
   * Request a stop. Only acts when the recorder is actively recording.
   * The `onStop` callback fires asynchronously once the underlying
   * `MediaRecorder` flushes its final chunks — at which point we
   * transition back to `'idle'`.
   */
  stop(): void {
    if (this.state !== 'recording') return;
    const recorder = this.recorder;
    if (!recorder) {
      // Defensive: state says recording but we have no recorder.
      // Reset to a coherent idle.
      this.setState('idle');
      return;
    }
    this.setState('stopping');
    try {
      recorder.stop();
    } catch (error: unknown) {
      // eslint-disable-next-line no-console
      console.warn(
        '[preview-recorder] failed to stop MediaRecorder: ' +
          (error instanceof Error ? error.message : String(error)),
      );
      // Surface whatever we collected so the caller doesn't lose data.
      const type = this.mimeTypeUsed;
      const blob = new Blob(
        this.chunks,
        type !== null ? { type } : undefined,
      );
      this.chunks = [];
      this.recorder = null;
      this.startedAt = null;
      this.setState('idle');
      try {
        this.opts.onStop(blob);
      } catch (cbErr: unknown) {
        // eslint-disable-next-line no-console
        console.warn(
          '[preview-recorder] onStop callback threw: ' +
            (cbErr instanceof Error ? cbErr.message : String(cbErr)),
        );
      }
      // Session 7.4 Track A — even on a failed stop, push whatever
      // we have to S3 so the row can be finalised by the modal.
      this.runUpload(blob);
    }
  }

  /**
   * Session 7.4 Track A — fire-and-forget upload glue. Resolves with
   * `onUploaded` on success, surfaces failures through `onError`. Never
   * throws; errors are caught and routed to the callback so the
   * recorder lifecycle stays in `'idle'` regardless.
   */
  private runUpload(blob: Blob): void {
    const target = this.opts.uploadTo;
    if (!target) return;
    uploadRecordingBlob(target.url, blob, this.opts.onUploadProgress)
      .then(() => {
        if (target.onUploaded) {
          try {
            target.onUploaded();
          } catch (error: unknown) {
            // eslint-disable-next-line no-console
            console.warn(
              '[preview-recorder] uploadTo.onUploaded threw: ' +
                (error instanceof Error ? error.message : String(error)),
            );
          }
        }
      })
      .catch((err: unknown) => {
        const e = err instanceof Error ? err : new Error(String(err));
        if (target.onError) {
          try {
            target.onError(e);
          } catch (error: unknown) {
            // eslint-disable-next-line no-console
            console.warn(
              '[preview-recorder] uploadTo.onError threw: ' +
                (error instanceof Error ? error.message : String(error)),
            );
          }
        } else {
          // eslint-disable-next-line no-console
          console.warn('[preview-recorder] upload failed: ' + e.message);
        }
      });
  }

  /** Current lifecycle state. */
  getState(): RecorderState {
    return this.state;
  }

  /**
   * Elapsed milliseconds since `start()` while recording, otherwise
   * 0. Returns 0 during the `'stopping'` transition so the UI timer
   * freezes immediately on stop click.
   */
  getElapsedMs(): number {
    if (this.state !== 'recording') return 0;
    if (this.startedAt === null) return 0;
    return Date.now() - this.startedAt;
  }

  /**
   * Negotiated MIME type. `null` when the browser fell through to its
   * platform default (no webm candidate matched and no override was
   * supplied) or when no recording has started yet.
   */
  getMimeType(): string | null {
    return this.mimeTypeUsed;
  }

  private setState(next: RecorderState): void {
    if (this.state === next) return;
    this.state = next;
    if (this.opts.onStateChange) {
      try {
        this.opts.onStateChange(next);
      } catch (error: unknown) {
        // eslint-disable-next-line no-console
        console.warn(
          '[preview-recorder] onStateChange observer threw: ' +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
  }
}
