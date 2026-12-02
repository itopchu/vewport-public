'use client';

import { create } from 'zustand';
import type {
  EditorEntityKind,
  EditorEntityUpdate,
} from '@vewport/shared-types';

/**
 * Phase 6c — editor presence / external-update awareness.
 *
 * The api broadcasts a typed `entity:updated` event on the `/dashboard`
 * namespace whenever a Design / Composition is mutated (gated server-side
 * behind the `REALTIME_LIVE_BINDING` flag, default off). `useScreensSocket`
 * validates each payload and pipes the latest {@link EditorEntityUpdate}
 * into this store, keyed by `${kind}:${id}`.
 *
 * Open editors then read their referenced (kind, id) pairs via
 * `useEntityBinding(kind, id)` to learn when something they have open was
 * changed elsewhere — by another user or another tab — so they can show a
 * non-blocking toast and live-refresh the affected preview.
 *
 * The store is intentionally local-only — it never persists to localStorage.
 * It accumulates the LATEST update per key (older `at` timestamps are
 * dropped) so a hook that mounts after an event still sees the current value;
 * the hook itself decides what is "newer than what I last reacted to" by
 * seeding off the first value it observes.
 */

/** Stable map key for an entity. */
export function editorEntityKey(kind: EditorEntityKind, id: string): string {
  return kind + ':' + id;
}

interface EditorPresenceState {
  /**
   * Map<`${kind}:${id}`, EditorEntityUpdate>. The most recent update seen
   * for each entity. Typed `ReadonlyMap` so consumers cannot mutate the
   * shared instance directly — all writes go through {@link applyUpdate}.
   */
  byKey: ReadonlyMap<string, EditorEntityUpdate>;

  /**
   * Record an incoming update. Keeps only the newest per key: an update with
   * an `at` that is older than (or equal to) the stored one is ignored, so a
   * late / out-of-order delivery never clobbers a fresher value. No-op when
   * nothing changes, avoiding needless re-renders.
   */
  applyUpdate: (update: EditorEntityUpdate) => void;

  /** Latest update for an entity, or null when none seen this session. */
  getUpdate: (kind: EditorEntityKind, id: string) => EditorEntityUpdate | null;

  /**
   * Wipe all presence. Called on `/dashboard` socket disconnect / unmount so
   * a stale map can't bleed into the next session.
   */
  clearAll: () => void;
}

const EMPTY: ReadonlyMap<string, EditorEntityUpdate> = new Map();

export const useEditorPresenceStore = create<EditorPresenceState>(
  (set, get) => ({
    byKey: EMPTY,

    applyUpdate: (update): void => {
      set((state) => {
        const key = editorEntityKey(update.kind, update.id);
        const existing = state.byKey.get(key);
        // Drop stale / duplicate deliveries: a `Date.parse` comparison keeps
        // only the strictly newer event. Equal timestamps are treated as
        // already-seen (the same mutation re-delivered on reconnect).
        if (existing && Date.parse(update.at) <= Date.parse(existing.at)) {
          return state;
        }
        const next = new Map(state.byKey);
        next.set(key, update);
        return { byKey: next };
      });
    },

    getUpdate: (kind, id): EditorEntityUpdate | null => {
      return get().byKey.get(editorEntityKey(kind, id)) ?? null;
    },

    clearAll: (): void => {
      set((state) => {
        if (state.byKey.size === 0) return state;
        return { byKey: EMPTY };
      });
    },
  }),
);

/**
 * Selector hook — returns the latest update for `(kind, id)`, re-rendering
 * only when that entity's update reference changes. `id` may be null while
 * an editor has nothing referenced yet, in which case this returns null.
 */
export function useEntityUpdate(
  kind: EditorEntityKind,
  id: string | null,
): EditorEntityUpdate | null {
  return useEditorPresenceStore((s) =>
    id === null ? null : (s.byKey.get(editorEntityKey(kind, id)) ?? null),
  );
}
