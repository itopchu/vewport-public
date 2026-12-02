'use client';

import { create } from 'zustand';

/**
 * Session 7.2 Track C — cross-app live-preview presence.
 *
 * The api broadcasts `preview:status-changed` events on the `/dashboard`
 * namespace whenever a designer starts or ends a preview against a screen.
 * Web clients pipe those events into this store; UI components (screen
 * tiles, designer modal) read from it to render the red "LIVE" pill and
 * the "Already live by: <name>" hint.
 *
 * The store is intentionally local-only — it never persists to localStorage.
 * On socket disconnect the dashboard hook calls `clearAll()` so a stale
 * presence map never survives a tab reconnect (the api re-emits current
 * state on reconnect).
 */

/**
 * Designer identity attached to a presence entry. Only the fields the UI
 * actually surfaces are tracked — we deliberately do NOT store an avatar
 * URL or email here. If those become needed, extend the api payload first
 * and add fields then.
 */
export interface PreviewPresenceDesigner {
  userId: string;
  name: string;
}

export interface PreviewPresence {
  screenId: string;
  designer: PreviewPresenceDesigner;
  /** ms-since-epoch on the receiving client (NOT server time). Used only
   *  for display ordering — never for security decisions. */
  startedAt: number;
}

interface LivePreviewPresenceState {
  /**
   * Map<screenId, PreviewPresence>. Source of truth for the "LIVE" pill.
   * Typed as `ReadonlyMap` to discourage consumers from mutating the
   * shared instance directly — all mutations must go through the
   * setter actions below so re-renders fire correctly.
   */
  byScreen: ReadonlyMap<string, PreviewPresence>;

  /**
   * Mark a screen as currently being previewed. Idempotent: a second call
   * for the same `screenId` REPLACES the existing entry (it does not
   * duplicate). The replacement matters when the api eventually reports a
   * different designer for the same screen (unlikely on the happy path
   * but possible after a fast handover).
   */
  setScreenPreviewing: (
    screenId: string,
    designer: PreviewPresenceDesigner,
  ) => void;

  /**
   * Mark a screen as idle (no active preview). No-op when the screen
   * isn't already tracked — keeps the state stable and avoids needless
   * re-renders.
   */
  setScreenIdle: (screenId: string) => void;

  /**
   * Wipe all presence. Called on `/dashboard` socket disconnect so a
   * stale map can't bleed into the next session.
   */
  clearAll: () => void;

  /** O(1) live-status lookup. Re-renders are NOT scoped — prefer
   *  `useScreenIsLive(screenId)` from a component. */
  isScreenLive: (screenId: string) => boolean;

  /** O(1) designer lookup. Returns null when the screen is idle. */
  getDesigner: (screenId: string) => PreviewPresenceDesigner | null;
}

const EMPTY: ReadonlyMap<string, PreviewPresence> = new Map();

export const useLivePreviewPresenceStore = create<LivePreviewPresenceState>(
  (set, get) => ({
    byScreen: EMPTY,

    setScreenPreviewing: (screenId, designer): void => {
      set((state) => {
        const next = new Map(state.byScreen);
        next.set(screenId, {
          screenId,
          designer,
          startedAt: Date.now(),
        });
        return { byScreen: next };
      });
    },

    setScreenIdle: (screenId): void => {
      set((state) => {
        if (!state.byScreen.has(screenId)) return state;
        const next = new Map(state.byScreen);
        next.delete(screenId);
        return { byScreen: next };
      });
    },

    clearAll: (): void => {
      set((state) => {
        if (state.byScreen.size === 0) return state;
        return { byScreen: EMPTY };
      });
    },

    isScreenLive: (screenId): boolean => {
      return get().byScreen.has(screenId);
    },

    getDesigner: (screenId): PreviewPresenceDesigner | null => {
      return get().byScreen.get(screenId)?.designer ?? null;
    },
  }),
);

/**
 * Selector hook — re-renders only when the queried screen's status flips.
 * Prefer this over reading `byScreen` directly in components.
 */
export function useScreenIsLive(screenId: string): boolean {
  return useLivePreviewPresenceStore((s) => s.byScreen.has(screenId));
}

/**
 * Selector hook — returns the designer driving the preview for `screenId`,
 * or `null` when the screen is idle. Re-renders only on designer/identity
 * change.
 */
export function useScreenDesigner(
  screenId: string,
): PreviewPresenceDesigner | null {
  return useLivePreviewPresenceStore(
    (s) => s.byScreen.get(screenId)?.designer ?? null,
  );
}
