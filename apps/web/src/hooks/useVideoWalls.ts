'use client';

/**
 * TanStack Query hooks for the `/video-walls` cluster (P1 #1 migration).
 *
 * Replaces the bespoke `useEffect` + local-`useState` fetch blocks the
 * list and detail pages used to carry. The list is cursor-paginated, so
 * it rides `useInfiniteQuery` with `getNextPageParam` derived from the
 * envelope's `nextCursor`; the detail view is a plain keyed `useQuery`.
 *
 * Every cache key includes the active org id (read from `useAuthStore`)
 * so an org switch produces a brand-new key namespace and the
 * `queryClient.clear()` wired in the dashboard layout is sufficient to
 * drop the prior org's rows — no cross-tenant content can survive a
 * switch. Queries are gated on a non-null org id via `enabled`.
 *
 * Genuine UI state (dialog open, inline edit buffers) stays in component
 * `useState`; only the server cache moves here.
 */

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import type {
  CreateVideoWallRequest,
  Playlist,
  UpdateVideoWallRequest,
  UpdateVideoWallTileRequest,
  VideoWall,
  VideoWallTile,
  VideoWallsListPage,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import {
  createVideoWall,
  deleteVideoWall,
  getVideoWall,
  listVideoWalls,
  updateVideoWall,
} from '@/lib/video-walls-api';
import { deleteTile, listTiles, updateTile } from '@/lib/video-wall-tiles-api';
import { listPlaylists } from '@/lib/playlists-api';

/** Page size requested per video-walls list fetch. */
export const VIDEO_WALLS_PAGE_SIZE = 24;

/**
 * Filters that participate in the list cache key. Empty today (the list
 * is unfiltered apart from cursor pagination), but modelled as an object
 * so a future search/sort can extend the key without a signature change.
 */
export interface VideoWallsListFilters {
  pageSize?: number;
}

/**
 * Query-key factory. `all` is the cluster root every mutation
 * invalidates; `list`/`detail`/`playlists` derive from it. The active
 * org id is the first segment after the namespace so an org switch
 * yields a disjoint key space.
 */
export const videoWallsKeys = {
  all: (orgId: string | null) => ['video-walls', orgId] as const,
  list: (orgId: string | null, filters: VideoWallsListFilters) =>
    [...videoWallsKeys.all(orgId), 'list', filters] as const,
  detail: (orgId: string | null, id: string) =>
    [...videoWallsKeys.all(orgId), 'detail', id] as const,
  /** Playlists are read on the detail page to populate zone pickers. */
  playlists: (orgId: string | null) =>
    [...videoWallsKeys.all(orgId), 'playlists'] as const,
  /**
   * One wall's tiles (the `/video-walls/:id/tiles` collection). The
   * dashboard socket patches this cache in place on `tile:status` so the
   * detail page's status badges flip live without a refetch.
   */
  tiles: (orgId: string | null, wallId: string) =>
    [...videoWallsKeys.all(orgId), 'tiles', wallId] as const,
};

/**
 * Cursor-paginated list of the active org's video walls. Wraps
 * `useInfiniteQuery`; `fetchNextPage()` loads the next cursor page and
 * `hasNextPage` reflects a non-null `nextCursor`. Flatten via
 * `data.pages.flatMap((p) => p.data)` at the call site.
 */
export function useVideoWallsInfiniteList(
  filters: VideoWallsListFilters = {},
): UseInfiniteQueryResult<InfiniteData<VideoWallsListPage>, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const pageSize = filters.pageSize ?? VIDEO_WALLS_PAGE_SIZE;
  return useInfiniteQuery({
    queryKey: videoWallsKeys.list(orgId, { pageSize }),
    queryFn: ({ pageParam }) =>
      listVideoWalls({
        pageSize,
        cursor: pageParam ?? undefined,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/**
 * Single video wall by id. Gated on a non-empty id (the route param is
 * `''` for one render before `useParams` resolves) and a non-null org.
 */
export function useVideoWall(id: string): UseQueryResult<VideoWall, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: videoWallsKeys.detail(orgId, id),
    queryFn: () => getVideoWall(id),
    enabled: !!orgId && id.length > 0,
    staleTime: 30_000,
  });
}

/**
 * Playlists for the active org, used by the detail page's zone playlist
 * pickers. The list endpoint can be unavailable for low-privilege roles;
 * the page tolerated an empty array there, so failures here fall back to
 * `[]` rather than surfacing an error that would block the whole page.
 */
export function useVideoWallPlaylists(): UseQueryResult<Playlist[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: videoWallsKeys.playlists(orgId),
    queryFn: async () => {
      try {
        const page = await listPlaylists();
        return page.data;
      } catch {
        return [] as Playlist[];
      }
    },
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/**
 * One wall's tiles in stable `positionIndex` order. Backs the detail
 * page's tiles section; the dashboard socket keeps each row's
 * `status`/`lastSeenAt` live by patching this cache on `tile:status`.
 */
export function useVideoWallTiles(
  wallId: string,
): UseQueryResult<VideoWallTile[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: videoWallsKeys.tiles(orgId, wallId),
    queryFn: () => listTiles(wallId),
    enabled: !!orgId && wallId.length > 0,
    staleTime: 30_000,
  });
}

/** Arguments for a tile update mutation. */
export interface UpdateVideoWallTileArgs {
  tileId: string;
  patch: UpdateVideoWallTileRequest;
}

/**
 * Patch one tile of a wall (rename / enabled from the detail page). On
 * success the returned row replaces its cache entry in place — no refetch,
 * and no other row is disturbed.
 */
export function useUpdateVideoWallTile(
  wallId: string,
): UseMutationResult<VideoWallTile, Error, UpdateVideoWallTileArgs> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: ({ tileId, patch }: UpdateVideoWallTileArgs) =>
      updateTile(wallId, tileId, patch),
    onSuccess: (saved) => {
      qc.setQueryData<VideoWallTile[]>(
        videoWallsKeys.tiles(orgId, wallId),
        (rows) => rows?.map((row) => (row.id === saved.id ? saved : row)),
      );
    },
  });
}

/**
 * Delete one tile of a wall. Drops the row from the tiles cache and
 * invalidates the cluster root so the wall's `tileCount` (detail header,
 * list card badge) catches up.
 */
export function useDeleteVideoWallTile(
  wallId: string,
): UseMutationResult<void, Error, string> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (tileId: string) => deleteTile(wallId, tileId),
    onSuccess: (_void, tileId) => {
      qc.setQueryData<VideoWallTile[]>(
        videoWallsKeys.tiles(orgId, wallId),
        (rows) => rows?.filter((row) => row.id !== tileId),
      );
      void qc.invalidateQueries({ queryKey: videoWallsKeys.detail(orgId, wallId) });
      void qc.invalidateQueries({
        queryKey: videoWallsKeys.list(orgId, { pageSize: VIDEO_WALLS_PAGE_SIZE }),
      });
    },
  });
}

/**
 * Create a video wall. The create dialog navigates straight into the new
 * wall's detail route on success, so the list isn't shown again until a
 * remount — but we still invalidate the cluster root so a back-navigation
 * paints the fresh list.
 */
export function useCreateVideoWall(): UseMutationResult<
  VideoWall,
  Error,
  CreateVideoWallRequest
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (payload: CreateVideoWallRequest) => createVideoWall(payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: videoWallsKeys.all(orgId) });
    },
  });
}

/** Arguments for an update mutation: the wall id plus the PATCH body. */
export interface UpdateVideoWallArgs {
  id: string;
  payload: UpdateVideoWallRequest;
}

/**
 * Partially update a video wall. On success the returned row is written
 * straight into the detail cache (so the open detail page reflects the
 * save without a refetch round-trip) and the cluster root is invalidated
 * so the list's name/counts catch up.
 */
export function useUpdateVideoWall(): UseMutationResult<
  VideoWall,
  Error,
  UpdateVideoWallArgs
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: ({ id, payload }: UpdateVideoWallArgs) =>
      updateVideoWall(id, payload),
    onSuccess: (saved) => {
      qc.setQueryData(videoWallsKeys.detail(orgId, saved.id), saved);
      void qc.invalidateQueries({ queryKey: videoWallsKeys.all(orgId) });
    },
  });
}

/**
 * Delete a video wall. Invalidates the cluster root so the list drops the
 * row on the next paint.
 */
export function useDeleteVideoWall(): UseMutationResult<void, Error, string> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (id: string) => deleteVideoWall(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: videoWallsKeys.all(orgId) });
    },
  });
}
