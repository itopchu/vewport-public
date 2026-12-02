import { Injectable, Logger } from '@nestjs/common';

/** A wake listener — invoked synchronously when a video-wall tile comes online. */
export type VideoWallWakeListener = () => void;

/**
 * In-process wake signal: "a video-wall tile just came ONLINE on this replica."
 *
 * Exists to break what would otherwise be a circular module import:
 * `VideoWallsModule` already imports `ScreensModule` (the ticker emits through
 * `ScreensGateway`), so `ScreensGateway` cannot inject
 * `VideoWallTickerService` back without a module cycle. Instead BOTH sides
 * import the tiny `SignalsModule`: the gateway fires this signal from its
 * tile-connect handler, and the dormant ticker subscribes to resume 1s
 * ticking immediately instead of waiting for its ~60s reconciliation probe.
 *
 * Deliberately in-process only (no Redis fan-out): another replica's dormant
 * ticker recovers via its own reconciliation probe within ≤60s, which is an
 * accepted bound (see VideoWallTickerService dormant-mode doc).
 *
 * The signal carries NO payload — it is a pure "probe now" hint, so a spurious
 * or missed invocation is always safe.
 */
@Injectable()
export class VideoWallWakeSignalService {
  private readonly logger = new Logger(VideoWallWakeSignalService.name);
  private readonly listeners = new Set<VideoWallWakeListener>();

  /**
   * Register a listener. Returns an unsubscribe function; callers MUST invoke
   * it on shutdown so a destroyed service never leaks a stale callback.
   */
  subscribe(listener: VideoWallWakeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Fire the signal. Never throws: each listener is isolated so a broken
   * subscriber can never leak an error back into the caller (the WS
   * connection handler must not drop a socket over a wake hint).
   */
  notifyTileOnline(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Video-wall wake listener failed (ignored): ' + err.message,
        );
      }
    }
  }
}
