'use client';

/**
 * P1 #1 — TanStack-Query data layer for the "playlists" cluster.
 *
 * Reads (list + detail) move off the page-local `useEffect` + Zustand fetch
 * blocks and onto React Query, so caching, background refetch, loading/error
 * state, and (crucially) org-scoped cache isolation are handled by the query
 * client rather than hand-rolled per page.
 *
 * Every key includes the active org id (`useAuthStore.activeOrgId`). An org
 * switch changes the key, so the old org's rows are never served to the new
 * org; it also pairs with the `queryClient.clear()` + dashboard remount the
 * shell runs on switch, making cross-tenant flashes impossible.
 *
 * The Zustand `playlistsStore` is intentionally KEPT and kept in sync from
 * here. It still has live consumers outside this cluster — `PlaylistsBulkActions`
 * (`removePlaylist`) and `useTourBehaviorContext` (`playlistsById` count) — so
 * the list query seeds it on success and the mutations mirror their effect
 * into it. Re-pointing those consumers onto the query cache is a later phase
 * (see the migration notes / risks), out of scope for this mechanical pass.
 */

import { useEffect } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import type {
  Playlist,
  PlaylistItem,
  PlaylistItemAdvance,
  PlaylistWithItems,
  ResolvedPlaylist,
  TransitionConfig,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { usePlaylistsStore } from '@/stores/playlistsStore';
import { useWorkflowProgressStore } from '@/stores/workflowProgressStore';
import {
  addPlaylistItem,
  createPlaylist,
  deletePlaylist,
  getPlaylist,
  getResolvedPlaylist,
  listPlaylists,
  removePlaylistItem,
  reorderPlaylistItems,
  updatePlaylist,
  updatePlaylistItem,
} from '@/lib/playlists-api';
import {
  removeById,
  useOptimisticListMutation,
  type OptimisticListMutationContext,
} from '@/hooks/useOptimisticListMutation';

/**
 * Filters the list query reacts to. `pageSize` caps how many rows a single
 * paged fetch pulls; the hook then pages through `meta.nextCursor` until the
 * server reports no more (mirrors the old `listPlaylists({ pageSize: 100 })`
 * single-shot read but follows the cursor so large orgs aren't truncated).
 */
export interface PlaylistsListFilters {
  pageSize?: number;
}

const DEFAULT_PAGE_SIZE = 100;

/**
 * Query-key factory. `all` is the cluster root every mutation invalidates;
 * `list` / `detail` / `resolved` hang off it so invalidating the root drops
 * every playlist query for the org in one call. `orgId` is always the first
 * dynamic segment so an org switch yields a fresh key.
 */
export const playlistsKeys = {
  all: (orgId: string | null) => ['playlists', orgId] as const,
  list: (orgId: string | null, filters: PlaylistsListFilters) =>
    [...playlistsKeys.all(orgId), 'list', filters] as const,
  detail: (orgId: string | null, id: string) =>
    [...playlistsKeys.all(orgId), 'detail', id] as const,
  resolved: (orgId: string | null, id: string) =>
    [...playlistsKeys.all(orgId), 'resolved', id] as const,
};

/**
 * Full-list read. Pages through every cursor server-side so the returned
 * array is the complete set the list page filters in memory (the list page
 * has always loaded the whole collection and filtered client-side).
 */
async function fetchAllPlaylists(pageSize: number): Promise<Playlist[]> {
  const out: Playlist[] = [];
  let cursor: string | undefined;
  // Bound the loop defensively so a misbehaving cursor can't spin forever.
  for (let guard = 0; guard < 1000; guard += 1) {
    const res = await listPlaylists({ pageSize, cursor });
    out.push(...res.data);
    if (!res.meta.nextCursor) break;
    cursor = res.meta.nextCursor;
  }
  return out;
}

/**
 * List hook. Returns the standard React Query result over the full playlist
 * collection AND seeds the Zustand store on success so the out-of-cluster
 * consumers (`PlaylistsBulkActions`, `useTourBehaviorContext`) keep reflecting
 * the same rows. `enabled` is gated on a resolved org so we never fetch with a
 * null tenant header.
 */
export function usePlaylistsList(
  filters: PlaylistsListFilters = {},
): UseQueryResult<Playlist[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const pageSize = filters.pageSize ?? DEFAULT_PAGE_SIZE;

  const query = useQuery<Playlist[], Error>({
    queryKey: playlistsKeys.list(orgId, { pageSize }),
    queryFn: () => fetchAllPlaylists(pageSize),
    enabled: !!orgId,
    staleTime: 30_000,
  });

  // Mirror the authoritative query data into the Zustand store so the other
  // (out-of-cluster) readers stay consistent without their own fetch. Runs on
  // every successful data identity change; the store's `setPlaylists` is a
  // cheap rebuild of an id-map.
  const { data } = query;
  const setPlaylists = usePlaylistsStore((s) => s.setPlaylists);
  useEffect(() => {
    if (data) setPlaylists(data, null);
  }, [data, setPlaylists]);

  return query;
}

/**
 * Detail hook — loads one playlist with its items. Disabled until `id` is a
 * non-empty string. Seeds the store (`upsertPlaylist` + `setItems`) so the
 * editor's existing `usePlaylist` / `usePlaylistItems` selectors and the tour
 * context keep working off the same snapshot.
 */
export function usePlaylistDetail(
  id: string | null | undefined,
): UseQueryResult<PlaylistWithItems, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const enabled = !!orgId && !!id;

  const query = useQuery<PlaylistWithItems, Error>({
    queryKey: playlistsKeys.detail(orgId, id ?? ''),
    queryFn: () => getPlaylist(id ?? ''),
    enabled,
    staleTime: 30_000,
  });

  // Seed the store ONCE per distinct id (keyed on `data?.id`), not on every
  // background refetch. The playlist editor keeps the store's item list fresh
  // through its own optimistic add / patch / reorder / remove flow; re-seeding
  // on a stale-time refetch would clobber an in-flight edit. The first load of
  // each id still populates `usePlaylist` / `usePlaylistItems` for the editor.
  const dataId = query.data?.id;
  const upsertPlaylist = usePlaylistsStore((s) => s.upsertPlaylist);
  const setItems = usePlaylistsStore((s) => s.setItems);
  useEffect(() => {
    const seed = query.data;
    if (seed) {
      upsertPlaylist(seed);
      setItems(seed.id, seed.items);
    }
    // Intentionally keyed on the resolved id, not the full data object, so a
    // background refetch of the same playlist does not overwrite live edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataId]);

  return query;
}

/**
 * Resolved-playlist read for the editor preview. Disabled until `id` is set;
 * callers additionally gate on whether the playlist currently has items so we
 * don't resolve an empty playlist (mirrors the old effect).
 */
export function useResolvedPlaylist(
  id: string | null | undefined,
  enabled: boolean,
): UseQueryResult<ResolvedPlaylist, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<ResolvedPlaylist, Error>({
    queryKey: playlistsKeys.resolved(orgId, id ?? ''),
    queryFn: () => getResolvedPlaylist(id ?? ''),
    enabled: !!orgId && !!id && enabled,
    staleTime: 30_000,
  });
}

/**
 * Create. On success the new playlist is mirrored into the store (the create
 * dialog navigates straight to the editor, which reads the store), the
 * workflow stepper's cached "has any playlist" generation is bumped so it
 * stops waiting on its 60s TTL, and the cluster root is invalidated so the
 * list refetches.
 */
export function useCreatePlaylist(): UseMutationResult<
  Playlist,
  Error,
  { name: string; description?: string; defaults?: { itemDurationSeconds: number; transition: TransitionConfig } }
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  const upsertPlaylist = usePlaylistsStore((s) => s.upsertPlaylist);
  return useMutation({
    mutationFn: createPlaylist,
    onSuccess: (created) => {
      upsertPlaylist(created);
      useWorkflowProgressStore.getState().bumpGeneration();
      void qc.invalidateQueries({ queryKey: playlistsKeys.all(orgId) });
    },
  });
}

/**
 * Delete a single playlist. The row it renders as (the `pageSize: 100` list
 * the `/playlists` page reads) is patched out the instant the mutation
 * fires, restored on error, and the Zustand mirror + workflow-stepper
 * generation are updated once the server confirms.
 */
export function useDeletePlaylist(): UseMutationResult<
  void,
  Error,
  string,
  OptimisticListMutationContext<Playlist[]>
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const removeFromStore = usePlaylistsStore((s) => s.removePlaylist);
  const key = playlistsKeys.list(orgId, { pageSize: DEFAULT_PAGE_SIZE });
  return useOptimisticListMutation<Playlist[], string, void>({
    queryKey: key,
    mutationFn: (id: string) => deletePlaylist(id),
    updater: (rows, id) => removeById(id, rows),
    onSuccessExtra: (_void, id) => {
      removeFromStore(id);
      useWorkflowProgressStore.getState().bumpGeneration();
    },
    invalidateKey: playlistsKeys.all(orgId),
  });
}

/**
 * Body shape for the playlist-level update (name + defaults). Matches
 * `updatePlaylist` in the api wrapper.
 */
export interface UpdatePlaylistBody {
  name?: string;
  description?: string;
  defaults?: {
    itemDurationSeconds: number;
    transition: TransitionConfig;
  };
}

/**
 * Update the playlist header / defaults. Mirrors the result into the store
 * and invalidates the detail + list so the editor and the list row reflect
 * the new name immediately.
 */
export function useUpdatePlaylist(
  id: string,
): UseMutationResult<Playlist, Error, UpdatePlaylistBody> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  const upsertPlaylist = usePlaylistsStore((s) => s.upsertPlaylist);
  return useMutation({
    mutationFn: (body: UpdatePlaylistBody) => updatePlaylist(id, body),
    onSuccess: (updated) => {
      upsertPlaylist(updated);
      void qc.invalidateQueries({ queryKey: playlistsKeys.all(orgId) });
    },
  });
}

/** Body for adding an item — exactly one of compositionId / designId. */
export interface AddPlaylistItemBody {
  compositionId?: string;
  designId?: string;
  durationSecondsOverride?: number;
  transitionOverride?: TransitionConfig;
  advance?: PlaylistItemAdvance | null;
}

/**
 * Add an item to a playlist. The editor drives the optimistic store update +
 * the follow-up `getPlaylist` refresh itself (it needs the new item id before
 * an optional reorder), so this hook deliberately returns the created item and
 * only invalidates the detail/list afterwards rather than touching the store —
 * the editor remains the single owner of item-list ordering during a mutation.
 */
export function useAddPlaylistItem(
  id: string,
): UseMutationResult<PlaylistItem, Error, AddPlaylistItemBody> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (body: AddPlaylistItemBody) => addPlaylistItem(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: playlistsKeys.detail(orgId, id) });
    },
  });
}

/** Patch shape for a single item (duration / transition / advance). */
export interface UpdatePlaylistItemBody {
  durationSecondsOverride?: number | null;
  transitionOverride?: TransitionConfig | null;
  advance?: PlaylistItemAdvance | null;
}

/** Update one playlist item. */
export function useUpdatePlaylistItem(
  id: string,
): UseMutationResult<
  PlaylistItem,
  Error,
  { itemId: string; patch: UpdatePlaylistItemBody }
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: ({ itemId, patch }: { itemId: string; patch: UpdatePlaylistItemBody }) =>
      updatePlaylistItem(id, itemId, patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: playlistsKeys.detail(orgId, id) });
    },
  });
}

/** Remove one playlist item. */
export function useRemovePlaylistItem(
  id: string,
): UseMutationResult<void, Error, string> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (itemId: string) => removePlaylistItem(id, itemId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: playlistsKeys.detail(orgId, id) });
    },
  });
}

/** Persist a new item order. */
export function useReorderPlaylistItems(
  id: string,
): UseMutationResult<PlaylistItem[], Error, string[]> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (itemIds: string[]) => reorderPlaylistItems(id, itemIds),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: playlistsKeys.detail(orgId, id) });
    },
  });
}
