'use client';

import { useMemo } from 'react';
import { create } from 'zustand';
import type { Playlist, PlaylistItem } from '@vewport/shared-types';

interface PlaylistsState {
  playlistsById: Record<string, Playlist>;
  itemsByPlaylistId: Record<string, PlaylistItem[]>;
  cursor: string | null;
  hasMore: boolean;
  setPlaylists: (playlists: Playlist[], cursor: string | null) => void;
  appendPlaylists: (playlists: Playlist[], cursor: string | null) => void;
  upsertPlaylist: (playlist: Playlist) => void;
  removePlaylist: (id: string) => void;
  setItems: (playlistId: string, items: PlaylistItem[]) => void;
  appendItem: (playlistId: string, item: PlaylistItem) => void;
  updateItem: (playlistId: string, item: PlaylistItem) => void;
  removeItem: (playlistId: string, itemId: string) => void;
  reorderItems: (playlistId: string, itemIds: string[]) => void;
  reset: () => void;
}

const INITIAL_STATE: Pick<
  PlaylistsState,
  'playlistsById' | 'itemsByPlaylistId' | 'cursor' | 'hasMore'
> = {
  playlistsById: {},
  itemsByPlaylistId: {},
  cursor: null,
  hasMore: false,
};

export const usePlaylistsStore = create<PlaylistsState>()((set) => ({
  ...INITIAL_STATE,
  setPlaylists: (playlists, cursor) => {
    const next: Record<string, Playlist> = {};
    for (const p of playlists) next[p.id] = p;
    set({ playlistsById: next, cursor, hasMore: cursor !== null });
  },
  appendPlaylists: (playlists, cursor) =>
    set((state) => {
      const next = { ...state.playlistsById };
      for (const p of playlists) next[p.id] = p;
      return { playlistsById: next, cursor, hasMore: cursor !== null };
    }),
  upsertPlaylist: (playlist) =>
    set((state) => ({
      playlistsById: { ...state.playlistsById, [playlist.id]: playlist },
    })),
  removePlaylist: (id) =>
    set((state) => {
      const playlistsById = { ...state.playlistsById };
      delete playlistsById[id];
      const itemsByPlaylistId = { ...state.itemsByPlaylistId };
      delete itemsByPlaylistId[id];
      return { playlistsById, itemsByPlaylistId };
    }),
  setItems: (playlistId, items) =>
    set((state) => ({
      itemsByPlaylistId: {
        ...state.itemsByPlaylistId,
        [playlistId]: [...items].sort((a, b) => a.position - b.position),
      },
    })),
  appendItem: (playlistId, item) =>
    set((state) => ({
      itemsByPlaylistId: {
        ...state.itemsByPlaylistId,
        [playlistId]: [
          ...(state.itemsByPlaylistId[playlistId] ?? []),
          item,
        ].sort((a, b) => a.position - b.position),
      },
    })),
  updateItem: (playlistId, item) =>
    set((state) => {
      const list = state.itemsByPlaylistId[playlistId] ?? [];
      const next = list.map((x) => (x.id === item.id ? item : x));
      return {
        itemsByPlaylistId: {
          ...state.itemsByPlaylistId,
          [playlistId]: next.sort((a, b) => a.position - b.position),
        },
      };
    }),
  removeItem: (playlistId, itemId) =>
    set((state) => {
      const list = state.itemsByPlaylistId[playlistId] ?? [];
      return {
        itemsByPlaylistId: {
          ...state.itemsByPlaylistId,
          [playlistId]: list.filter((x) => x.id !== itemId),
        },
      };
    }),
  reorderItems: (playlistId, itemIds) =>
    set((state) => {
      const list = state.itemsByPlaylistId[playlistId] ?? [];
      const byId = new Map(list.map((x) => [x.id, x]));
      const next: PlaylistItem[] = [];
      itemIds.forEach((id, index) => {
        const item = byId.get(id);
        if (item) next.push({ ...item, position: index });
      });
      return {
        itemsByPlaylistId: { ...state.itemsByPlaylistId, [playlistId]: next },
      };
    }),
  reset: () => set(INITIAL_STATE),
}));

export function usePlaylistsList(): Playlist[] {
  const byId = usePlaylistsStore((s) => s.playlistsById);
  return useMemo(() => {
    return Object.values(byId).sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
  }, [byId]);
}

export function usePlaylist(id: string | null | undefined): Playlist | null {
  return usePlaylistsStore((s) => (id ? (s.playlistsById[id] ?? null) : null));
}

export function usePlaylistItems(id: string | null | undefined): PlaylistItem[] {
  return usePlaylistsStore((s) => (id ? (s.itemsByPlaylistId[id] ?? []) : []));
}
