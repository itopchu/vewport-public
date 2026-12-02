'use client';

import { create } from 'zustand';

/**
 * PERFORMANCE_PLAN 4.1 (web) — live now-playing playhead delivered over the
 * `/dashboard` socket's `screen:now-playing` event (fired on every player
 * heartbeat, ~30s per screen), which replaces the tight 5s HTTP poll as the
 * PRIMARY update path for the screen-detail Overview page's Now Playing
 * card. `useScreensSocket`'s `screen:now-playing` handler is the only writer
 * of this store; `NowPlayingCard` is the only reader.
 *
 * Only one screen's detail page can be mounted at a time, so this store
 * intentionally holds a single "active" screen id + its single latest patch
 * rather than a per-screen map. A patch for a screen nobody is viewing is
 * dropped at the source (`applyNowPlaying`) — active-only, matching the
 * "never fetch for screens nobody is viewing" rule for the refetch signal
 * below.
 */

export interface LiveNowPlayingPatch {
  screenId: string;
  itemId: string;
  positionSeconds: number;
  durationSeconds: number | null;
  /** Server-stamped ISO timestamp — display/debug ONLY (mirrors the
   *  `ScreenNowPlaying.playhead.reportedAt` convention from FX3b): never
   *  gate freshness or extrapolate against it, only against `receivedAt`. */
  at: string;
  /** Browser-clock (`Date.now()`) receipt time — the ONLY clock the
   *  consuming card's freshness gate and extrapolation may use. */
  receivedAt: number;
}

interface NowPlayingLiveEvent {
  screenId: string;
  playhead: {
    itemId: string;
    positionSeconds: number;
    durationSeconds: number | null;
  } | null;
  itemChanged: boolean;
  at: string;
}

interface NowPlayingLiveState {
  /** The screen currently mounted on the screen-detail Overview page, or
   *  null when no detail page is open. Registered by `NowPlayingCard`'s
   *  mount effect. */
  activeScreenId: string | null;

  /** Latest WS-patched playhead for `activeScreenId`, or null. Always for
   *  the active screen — see the module doc comment. */
  patch: LiveNowPlayingPatch | null;

  /** The last itemId observed over the live channel for the active screen
   *  (the REST poll carries no itemId, only an index) — used to defensively
   *  detect an item change even if the server's own `itemChanged` flag were
   *  ever wrong. */
  lastItemId: string | null;

  /** Bumped whenever the active screen's item changes (server-flagged via
   *  `itemChanged`, or an itemId mismatch is detected). The Overview page
   *  watches this to trigger an immediate full now-playing refetch — this
   *  is active-only by construction, since it only ever changes in response
   *  to an event that already passed the active-screen gate. */
  refetchNonce: number;

  /** Registers `screenId` as the screen currently being viewed. Switching to
   *  a different screen resets `patch`/`lastItemId` — a stale patch from the
   *  previous screen must never bleed into the next one. Re-registering the
   *  same screen (e.g. a React StrictMode double-invoke) is a no-op. */
  setActiveScreen: (screenId: string) => void;

  /** Unregisters `screenId` IF it is still the active one — guards a stale
   *  unmount cleanup from clearing a screen that became active again (or a
   *  different screen) in the meantime. */
  clearActiveScreen: (screenId: string) => void;

  /** Applies an incoming `screen:now-playing` socket event. Active-only: a
   *  no-op when the event isn't for the currently-viewed screen. */
  applyNowPlaying: (event: NowPlayingLiveEvent) => void;
}

export const useNowPlayingLiveStore = create<NowPlayingLiveState>((set, get) => ({
  activeScreenId: null,
  patch: null,
  lastItemId: null,
  refetchNonce: 0,

  setActiveScreen: (screenId): void => {
    set((state) => {
      if (state.activeScreenId === screenId) return state;
      return { activeScreenId: screenId, patch: null, lastItemId: null };
    });
  },

  clearActiveScreen: (screenId): void => {
    set((state) => {
      if (state.activeScreenId !== screenId) return state;
      return { activeScreenId: null, patch: null, lastItemId: null };
    });
  },

  applyNowPlaying: (event): void => {
    const state = get();
    if (state.activeScreenId !== event.screenId) return;

    const incomingItemId = event.playhead?.itemId ?? null;
    const mismatch =
      state.lastItemId !== null &&
      incomingItemId !== null &&
      incomingItemId !== state.lastItemId;

    set({
      patch: event.playhead
        ? {
            screenId: event.screenId,
            itemId: event.playhead.itemId,
            positionSeconds: event.playhead.positionSeconds,
            durationSeconds: event.playhead.durationSeconds,
            at: event.at,
            receivedAt: Date.now(),
          }
        : null,
      lastItemId: incomingItemId,
      refetchNonce:
        event.itemChanged || mismatch ? state.refetchNonce + 1 : state.refetchNonce,
    });
  },
}));

/**
 * Selector — the active screen's live-patched playhead, or null when
 * `screenId` isn't the currently-viewed screen (or no patch has arrived
 * yet). Re-renders only when the selected value changes.
 */
export function useLiveNowPlayingPatch(screenId: string): LiveNowPlayingPatch | null {
  return useNowPlayingLiveStore((s) => (s.activeScreenId === screenId ? s.patch : null));
}

/**
 * Selector — the refetch nonce for `screenId`. Returns the last-known value
 * unchanged when `screenId` isn't the active screen, which is a safe no-op:
 * a card that isn't mounted for the active screen never reads this value.
 */
export function useNowPlayingRefetchNonce(screenId: string): number {
  return useNowPlayingLiveStore((s) => (s.activeScreenId === screenId ? s.refetchNonce : 0));
}
