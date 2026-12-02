'use client';

import { useMemo } from 'react';
import { create } from 'zustand';
import type { MediaAsset, MediaType, StorageUsage } from '@vewport/shared-types';

interface MediaState {
  assetsById: Record<string, MediaAsset>;
  cursor: string | null;
  hasMore: boolean;
  usage: StorageUsage | null;
  setAssets: (assets: MediaAsset[], cursor: string | null) => void;
  appendAssets: (assets: MediaAsset[], cursor: string | null) => void;
  upsertAsset: (asset: MediaAsset) => void;
  removeAsset: (id: string) => void;
  setUsage: (usage: StorageUsage) => void;
  reset: () => void;
}

const INITIAL_STATE: Pick<MediaState, 'assetsById' | 'cursor' | 'hasMore' | 'usage'> = {
  assetsById: {},
  cursor: null,
  hasMore: false,
  usage: null,
};

export const useMediaStore = create<MediaState>()((set) => ({
  ...INITIAL_STATE,
  setAssets: (assets, cursor) => {
    const next: Record<string, MediaAsset> = {};
    for (const a of assets) next[a.id] = a;
    set({ assetsById: next, cursor, hasMore: cursor !== null });
  },
  appendAssets: (assets, cursor) =>
    set((state) => {
      const next = { ...state.assetsById };
      for (const a of assets) next[a.id] = a;
      return { assetsById: next, cursor, hasMore: cursor !== null };
    }),
  upsertAsset: (asset) =>
    set((state) => ({
      assetsById: { ...state.assetsById, [asset.id]: asset },
    })),
  removeAsset: (id) =>
    set((state) => {
      if (!(id in state.assetsById)) return state;
      const { [id]: _removed, ...rest } = state.assetsById;
      return { assetsById: rest };
    }),
  setUsage: (usage) => set({ usage }),
  reset: () => set({ ...INITIAL_STATE }),
}));

function sortByCreatedDesc(items: MediaAsset[]): MediaAsset[] {
  return [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface MediaListFilter {
  mediaType?: MediaType;
  tag?: string;
  search?: string;
}

function matchesFilter(asset: MediaAsset, filter: MediaListFilter | undefined): boolean {
  if (!filter) return true;
  if (filter.mediaType && asset.mediaType !== filter.mediaType) return false;
  if (filter.tag && !asset.tags.includes(filter.tag)) return false;
  if (filter.search) {
    const q = filter.search.toLowerCase();
    const haystack = `${asset.fileName.toLowerCase()} ${asset.originalName.toLowerCase()}`;
    if (!haystack.includes(q)) return false;
  }
  return true;
}

export function useMediaList(filter?: MediaListFilter): MediaAsset[] {
  const map = useMediaStore((state) => state.assetsById);
  // Intentional: depend on filter's primitive fields rather than the
  // object identity. Callers often pass a new literal each render
  // and full-object identity would invalidate the memo every time.
  return useMemo(
    () => sortByCreatedDesc(Object.values(map).filter((a) => matchesFilter(a, filter))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [map, filter?.mediaType, filter?.tag, filter?.search],
  );
}

export function useMediaAsset(id: string | undefined): MediaAsset | undefined {
  return useMediaStore((state) => (id ? state.assetsById[id] : undefined));
}

export function useMediaCursor(): { cursor: string | null; hasMore: boolean } {
  const cursor = useMediaStore((state) => state.cursor);
  const hasMore = useMediaStore((state) => state.hasMore);
  return { cursor, hasMore };
}

export function useStorageUsage(): StorageUsage | null {
  return useMediaStore((state) => state.usage);
}
