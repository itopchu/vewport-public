import { Injectable, Logger } from '@nestjs/common';

/** A change listener — invoked synchronously with the edited playlist's id. */
export type PlaylistChangedListener = (playlistId: string) => void;

/**
 * In-process change signal: "a playlist (or a composition placed on one) was
 * just edited on this replica."
 *
 * Exists for the same reason as {@link VideoWallWakeSignalService}: the
 * video-wall ticker caches resolved zone playlists (see
 * `VideoWallTickerService`) and must drop an entry the moment its playlist
 * changes, but `PlaylistsModule` cannot reach into `VideoWallsModule`
 * without a module cycle (`VideoWallsModule` already imports
 * `PlaylistsModule` — the ticker resolves through `PlaylistsService`).
 * Instead BOTH sides import the tiny leaf `SignalsModule`:
 * `PlaylistsService.fanOutPlaylistUpdated` — the single chokepoint every
 * playlist write path funnels through — fires this signal, and the ticker
 * subscribes to invalidate exactly that playlist's cache entry.
 *
 * Deliberately in-process only (no Redis fan-out), mirroring the wake
 * signal: a replica that did NOT handle the write falls back on the ticker
 * cache's TTL, an accepted ≤5s correction-staleness bound (see the
 * VideoWallTickerService class doc).
 *
 * The signal is only a hint — a spurious invocation causes at most one
 * redundant re-resolve, and a missed one is healed by the TTL.
 */
@Injectable()
export class PlaylistChangedSignalService {
  private readonly logger = new Logger(PlaylistChangedSignalService.name);
  private readonly listeners = new Set<PlaylistChangedListener>();

  /**
   * Register a listener. Returns an unsubscribe function; callers MUST invoke
   * it on shutdown so a destroyed service never leaks a stale callback.
   */
  subscribe(listener: PlaylistChangedListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Fire the signal. Never throws: each listener is isolated so a broken
   * subscriber can never leak an error back into the playlist write path.
   */
  notifyPlaylistChanged(playlistId: string): void {
    for (const listener of this.listeners) {
      try {
        listener(playlistId);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Playlist-changed listener failed (ignored): ' + err.message,
        );
      }
    }
  }
}
