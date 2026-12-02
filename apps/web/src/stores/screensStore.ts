'use client';

import { useMemo } from 'react';
import { create } from 'zustand';
import type { Screen, ScreenGroup, ScreenStatus } from '@vewport/shared-types';
import { ScreenStatus as ScreenStatusEnum } from '@vewport/shared-types';

interface ScreensState {
  screensById: Record<string, Screen>;
  groupsById: Record<string, ScreenGroup>;
  selectedScreenId: string | null;
  setScreens: (screens: Screen[]) => void;
  upsertScreens: (screens: Screen[]) => void;
  upsertScreen: (screen: Screen) => void;
  patchStatus: (screenId: string, status: ScreenStatus, lastSeenAt: string | null) => void;
  patchPlaylist: (
    screenId: string,
    currentPlaylistId: string | null,
    currentPlaylistName: string | null,
  ) => void;
  removeScreen: (id: string) => void;
  setGroups: (groups: ScreenGroup[]) => void;
  upsertGroup: (group: ScreenGroup) => void;
  removeGroup: (id: string) => void;
  setSelected: (id: string | null) => void;
  reset: () => void;
}

const INITIAL_STATE: Pick<ScreensState, 'screensById' | 'groupsById' | 'selectedScreenId'> = {
  screensById: {},
  groupsById: {},
  selectedScreenId: null,
};

/**
 * Returns `true` when a snapshot block carries a real, displayable frame
 * (`available`/`stale` with a signed URL). Used by the merge guard below to
 * decide whether an incoming row's (often `none`) snapshot should clobber an
 * existing richer one.
 */
function hasRealFrame(snapshot: Screen['snapshot']): boolean {
  return (
    snapshot != null &&
    (snapshot.state === 'available' || snapshot.state === 'stale') &&
    typeof snapshot.signedUrl === 'string' &&
    snapshot.signedUrl.length > 0
  );
}

/**
 * Merge an incoming screen row over an existing one, preserving a richer
 * snapshot. The LIST endpoint only signs a real frame for `available`/`stale`
 * rows and caps the sign count, and several write endpoints (create/update/
 * assign) return a bare `none` snapshot. Letting those clobber a previously
 * hydrated frame would flicker the preview back to the placeholder. So when
 * the incoming row lacks a real frame but the existing one has one, keep the
 * existing snapshot; otherwise take the incoming value verbatim.
 */
function mergePreservingSnapshot(existing: Screen | undefined, incoming: Screen): Screen {
  if (!existing) return incoming;
  if (!hasRealFrame(incoming.snapshot) && hasRealFrame(existing.snapshot)) {
    return { ...incoming, snapshot: existing.snapshot };
  }
  return incoming;
}

export const useScreensStore = create<ScreensState>()((set) => ({
  ...INITIAL_STATE,
  setScreens: (screens) =>
    set((state) => {
      // Seed the list, but don't let a fresh list page (whose rows past the
      // sign cap, or whose unbound rows, carry a `none` snapshot) wipe a
      // snapshot we already hydrated for the same screen. See
      // mergePreservingSnapshot.
      const next: Record<string, Screen> = {};
      for (const screen of screens) {
        next[screen.id] = mergePreservingSnapshot(state.screensById[screen.id], screen);
      }
      return { screensById: next };
    }),
  upsertScreen: (screen) =>
    set((state) => ({
      screensById: {
        ...state.screensById,
        [screen.id]: mergePreservingSnapshot(state.screensById[screen.id], screen),
      },
    })),
  // Bulk merge — used by the lazily-paged screens list to fold each loaded
  // page into the shared cache WITHOUT dropping rows from other pages or
  // other consumers (unlike `setScreens`, which rebuilds the map). Snapshot
  // preservation matches `upsertScreen`. No-op short-circuit on an empty batch.
  upsertScreens: (screens) =>
    set((state) => {
      if (screens.length === 0) return state;
      const next: Record<string, Screen> = { ...state.screensById };
      for (const screen of screens) {
        next[screen.id] = mergePreservingSnapshot(next[screen.id], screen);
      }
      return { screensById: next };
    }),
  patchStatus: (screenId, status, lastSeenAt) =>
    set((state) => {
      const existing = state.screensById[screenId];
      if (!existing) return state;
      // Only touch status + lastSeenAt; leave the rest of the screen intact.
      if (existing.status === status && existing.lastSeenAt === lastSeenAt) {
        return state;
      }
      return {
        screensById: {
          ...state.screensById,
          [screenId]: { ...existing, status, lastSeenAt },
        },
      };
    }),
  patchPlaylist: (screenId, currentPlaylistId, currentPlaylistName) =>
    set((state) => {
      const existing = state.screensById[screenId];
      if (!existing) return state;
      // Only touch the playlist binding + its denormalized name; leave the
      // rest of the screen intact. Mirrors `patchStatus`.
      if (
        existing.currentPlaylistId === currentPlaylistId &&
        (existing.currentPlaylistName ?? null) === currentPlaylistName
      ) {
        return state;
      }
      return {
        screensById: {
          ...state.screensById,
          [screenId]: { ...existing, currentPlaylistId, currentPlaylistName },
        },
      };
    }),
  removeScreen: (id) =>
    set((state) => {
      if (!(id in state.screensById)) return state;
      const { [id]: _removed, ...rest } = state.screensById;
      const selectedScreenId = state.selectedScreenId === id ? null : state.selectedScreenId;
      return { screensById: rest, selectedScreenId };
    }),
  setGroups: (groups) => {
    const next: Record<string, ScreenGroup> = {};
    for (const group of groups) {
      next[group.id] = group;
    }
    set({ groupsById: next });
  },
  upsertGroup: (group) =>
    set((state) => ({
      groupsById: { ...state.groupsById, [group.id]: group },
    })),
  removeGroup: (id) =>
    set((state) => {
      if (!(id in state.groupsById)) return state;
      const { [id]: _removed, ...rest } = state.groupsById;
      return { groupsById: rest };
    }),
  setSelected: (id) => set({ selectedScreenId: id }),
  reset: () => set({ ...INITIAL_STATE }),
}));

// ---------------------------------------------------------------------------
// Selector hooks
// ---------------------------------------------------------------------------

export interface OnlineCounts {
  online: number;
  offline: number;
  total: number;
  onlinePct: number;
}

function sortByName<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Returns all screens sorted by name. The returned array reference is memoized
 * per-render against the underlying `screensById` map so consumers don't
 * re-render on unrelated store changes.
 */
export function useScreensList(): Screen[] {
  const map = useScreensStore((state) => state.screensById);
  return useMemo(() => sortByName(Object.values(map)), [map]);
}

/**
 * Look up a screen by either its UUID (canonical primary key) or its
 * slug (URL identifier). The store is keyed by UUID; when callers pass
 * a slug — typically the `[id]` param of the detail page after the
 * URL-slug rollout — we fall back to a linear scan. The map is small
 * enough (<= a few hundred screens per org) that this is cheaper than
 * maintaining a second slug index.
 */
export function useScreen(idOrSlug: string | undefined): Screen | undefined {
  return useScreensStore((state) => {
    if (!idOrSlug) return undefined;
    const direct = state.screensById[idOrSlug];
    if (direct) return direct;
    for (const screen of Object.values(state.screensById)) {
      if (screen.slug === idOrSlug) return screen;
    }
    return undefined;
  });
}

export function useOnlineCount(): OnlineCounts {
  const map = useScreensStore((state) => state.screensById);
  return useMemo(() => {
    const screens = Object.values(map);
    const total = screens.length;
    let online = 0;
    for (const screen of screens) {
      if (screen.status === ScreenStatusEnum.ONLINE) online += 1;
    }
    const offline = total - online;
    const onlinePct = total === 0 ? 0 : Math.round((online / total) * 100);
    return { online, offline, total, onlinePct };
  }, [map]);
}

export function useGroupsList(): ScreenGroup[] {
  const map = useScreensStore((state) => state.groupsById);
  return useMemo(() => sortByName(Object.values(map)), [map]);
}

export function useGroup(id: string | undefined): ScreenGroup | undefined {
  return useScreensStore((state) => (id ? state.groupsById[id] : undefined));
}

export function useSelectedScreenId(): string | null {
  return useScreensStore((state) => state.selectedScreenId);
}
