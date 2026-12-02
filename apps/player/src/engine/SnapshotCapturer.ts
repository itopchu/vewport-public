import * as htmlToImage from 'html-to-image';
import { SCREEN_SNAPSHOT_MAX_BYTES } from '@vewport/shared-types';
import {
  commitSnapshot,
  describeError,
  requestSnapshotUploadUrl,
  type SnapshotState,
} from '../utils/api';
import { logger } from '../utils/logger';

export type ContentKind =
  | 'design'
  | 'playlist'
  | 'livestream'
  | 'videowall'
  | 'sleep'
  | null;

export interface SnapshotCapturerOptions {
  screenId: string;
  /** Returns the DOM root the capturer should rasterize. Read each tick. */
  getContentRoot: () => HTMLElement | null;
  /** Returns the current content kind so the capturer can branch. */
  getCurrentKind: () => ContentKind;
  /** Tick interval. Default 60 s. */
  intervalMs?: number;
  /** Debounce window after a content-change captureNow request. Default 2 s. */
  changeDebounceMs?: number;
  /** Long edge of the JPEG output. Default 480 px — keeps file ≤ ~30 KB. */
  longEdgePx?: number;
  /** Test seam — defaults to window/document. */
  win?: Window & typeof globalThis;
}

const DEFAULT_INTERVAL_MS = 60_000;
const DEFAULT_DEBOUNCE_MS = 2_000;
const DEFAULT_LONG_EDGE = 480;
const JPEG_QUALITY = 0.7;
const MAX_BYTES = SCREEN_SNAPSHOT_MAX_BYTES;

/**
 * Phase B — periodic low-resolution capture of what the screen is
 * playing, uploaded to the per-screen storage slot via the Phase A
 * endpoints. By design:
 *
 *   - Paused while the page is `visibilityState=hidden` so we don't
 *     burn CPU + bandwidth when the operator stows the kiosk tab.
 *   - Paused while `navigator.onLine === false` so we don't queue
 *     uploads that will fail.
 *   - For `livestream` we commit `unavailable_cors` once per swap and
 *     stop — Phase C's server-side ffmpeg worker handles those frames.
 *   - We hash the JPEG bytes via SHA-256 and skip the PUT entirely if
 *     the hash matches the last successful commit (single-frame dedup
 *     for static designs).
 */
export class SnapshotCapturer {
  private readonly screenId: string;
  private readonly getContentRoot: () => HTMLElement | null;
  private readonly getCurrentKind: () => ContentKind;
  private readonly intervalMs: number;
  private readonly changeDebounceMs: number;
  private readonly longEdgePx: number;
  private readonly win: Window & typeof globalThis;

  private timer: ReturnType<typeof setInterval> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private inflight = false;
  private lastCommittedHash: string | null = null;
  private lastEmittedKindSentinel: ContentKind | null = null;
  private readonly visibilityHandler = (): void => {
    if (this.win.document.visibilityState === 'visible') this.captureNow('visible');
  };
  private readonly onlineHandler = (): void => {
    this.captureNow('online');
  };

  constructor(opts: SnapshotCapturerOptions) {
    this.screenId = opts.screenId;
    this.getContentRoot = opts.getContentRoot;
    this.getCurrentKind = opts.getCurrentKind;
    this.intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.changeDebounceMs = opts.changeDebounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.longEdgePx = opts.longEdgePx ?? DEFAULT_LONG_EDGE;
    this.win = opts.win ?? (window as Window & typeof globalThis);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.timer = setInterval(() => {
      void this.tick('interval');
    }, this.intervalMs);
    this.win.document.addEventListener('visibilitychange', this.visibilityHandler);
    this.win.addEventListener('online', this.onlineHandler);
    logger.info('[sc-player] SnapshotCapturer started interval=' + String(this.intervalMs) + 'ms');
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.win.document.removeEventListener('visibilitychange', this.visibilityHandler);
    this.win.removeEventListener('online', this.onlineHandler);
    logger.info('[sc-player] SnapshotCapturer stopped');
  }

  /**
   * Request a debounced capture. Call after content changes so the
   * dashboard sees the new frame quickly without spamming uploads
   * during multi-step transitions (design swap, transitions, etc.).
   */
  captureNow(reason: string): void {
    if (!this.started) return;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.tick(reason);
    }, this.changeDebounceMs);
  }

  /**
   * Reset the per-content-swap "I already emitted the sentinel" state.
   * Called by PlayerEngine when content changes so iframe sentinels
   * fire again for the new content rather than being suppressed.
   */
  onContentSwapped(): void {
    this.lastEmittedKindSentinel = null;
    this.lastCommittedHash = null;
  }

  private async tick(reason: string): Promise<void> {
    if (!this.started) return;
    if (this.inflight) return;
    if (this.win.document.visibilityState !== 'visible') return;
    if (typeof this.win.navigator !== 'undefined' && this.win.navigator.onLine === false) return;

    const kind = this.getCurrentKind();
    if (kind === null) return;

    this.inflight = true;
    try {
      if (kind === 'livestream') {
        await this.commitSentinel('unavailable_cors');
        return;
      }
      // For design / playlist / videowall / sleep we rasterize the DOM
      // via html-to-image. (The player's renderer is DOM-based; there is
      // no Fabric canvas on this side.) For `sleep` the content root is a
      // single solid-black fill, so this captures one black frame which
      // then dedups by hash — the dashboard reflects the real blanked
      // screen instead of showing a stale "now playing" frame.
      const root = this.getContentRoot();
      if (!root || root.clientWidth === 0 || root.clientHeight === 0) return;

      const blob = await this.encodeFrame(root);
      if (!blob) return;
      if (blob.size > MAX_BYTES) {
        logger.warn(
          '[sc-player] snapshot exceeded max bytes — got ' +
            String(blob.size) +
            ' > ' +
            String(MAX_BYTES) +
            ' (reason=' + reason + ')',
        );
        return;
      }
      const buffer = await blob.arrayBuffer();
      const hash = await sha256Hex(buffer, this.win);
      if (hash === this.lastCommittedHash) return; // identical frame; dashboard already up to date

      const bundle = await requestSnapshotUploadUrl(this.screenId, blob.size);
      const putRes = await this.win.fetch(bundle.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': bundle.contentType },
        body: blob,
      });
      if (!putRes.ok) {
        logger.warn(
          '[sc-player] snapshot PUT failed status=' +
            String(putRes.status) +
            ' (reason=' + reason + ')',
        );
        return;
      }
      const commit = await commitSnapshot(this.screenId, {
        contentHash: hash,
        byteSize: blob.size,
        state: 'available',
      });
      if (!commit.skipped) {
        logger.info(
          '[sc-player] snapshot committed reason=' + reason +
            ' bytes=' + String(blob.size) +
            ' updatedAt=' + commit.updatedAt,
        );
      }
      this.lastCommittedHash = hash;
    } catch (error: unknown) {
      logger.warn('[sc-player] snapshot tick failed: ' + describeError(error));
    } finally {
      this.inflight = false;
    }
  }

  private async commitSentinel(state: SnapshotState): Promise<void> {
    if (this.lastEmittedKindSentinel === this.getCurrentKind()) return;
    try {
      await commitSnapshot(this.screenId, { contentHash: zeroHash, byteSize: 0, state });
      this.lastEmittedKindSentinel = this.getCurrentKind();
      logger.info('[sc-player] snapshot sentinel ' + state);
    } catch (error: unknown) {
      logger.warn('[sc-player] snapshot sentinel commit failed: ' + describeError(error));
    }
  }

  private async encodeFrame(root: HTMLElement): Promise<Blob | null> {
    // Compute the target pixel-ratio so the long edge lands on longEdgePx
    // regardless of how big the actual mount is. html-to-image multiplies
    // canvasWidth by pixelRatio internally.
    const longEdge = Math.max(root.clientWidth, root.clientHeight) || this.longEdgePx;
    const pixelRatio = Math.min(1, this.longEdgePx / longEdge);
    try {
      const blob = await htmlToImage.toBlob(root, {
        type: 'image/jpeg',
        quality: JPEG_QUALITY,
        pixelRatio,
        backgroundColor: '#000',
        // Skip embedding cross-origin font requests etc — if they fail
        // the captured frame just inherits the system font. That's
        // acceptable for a 480-px preview.
        skipFonts: true,
        // Cross-origin images would taint the canvas; html-to-image
        // already retries with no-cors and degrades gracefully.
        cacheBust: false,
      });
      return blob;
    } catch (error: unknown) {
      // Most commonly: cross-origin tainted canvas (DOMException). Log
      // once and bail — Phase D will emit a richer sentinel for these.
      logger.warn('[sc-player] snapshot encode failed: ' + describeError(error));
      return null;
    }
  }
}

const zeroHash = '0000000000000000000000000000000000000000000000000000000000000000';

async function sha256Hex(
  buffer: ArrayBuffer,
  win: Window & typeof globalThis,
): Promise<string> {
  const digest = await win.crypto.subtle.digest('SHA-256', buffer);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return hex;
}
