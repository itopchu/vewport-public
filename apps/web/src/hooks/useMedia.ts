'use client';

/**
 * P1 #1 — TanStack-Query data layer for the **media** cluster.
 *
 * Replaces the `/media` page's hand-rolled `useEffect` → Zustand fetch
 * loop with cache-backed queries + mutations. Every query key embeds the
 * active org id so an org switch (which calls `queryClient.clear()` in the
 * dashboard shell) drops the prior org's media automatically and the
 * keyed subtree refetches against the new org — no cross-tenant leak.
 *
 * The legacy `mediaStore` (in `@/stores/mediaStore`) is intentionally
 * KEPT: it is still read passively by out-of-cluster consumers —
 *   - `sidebar.tsx`            → storage-usage caption,
 *   - `dashboard/page.tsx`     → storage stat card + attention items,
 *   - `useTourBehaviorContext` → onboarding `mediaCount` signal,
 *   - `MediaPickerDialog` / `MediaRenameDialog` → best-effort upserts.
 * To keep those readers fresh without editing their files, the list and
 * usage queries here MIRROR their results into the store on success. The
 * page no longer OWNS the fetch — it just reads the query — but the store
 * stays a live read-model for everyone else. A follow-up phase can retire
 * the mirror once those consumers also move to these hooks.
 */

import { useEffect } from 'react';
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  MediaAssetStatus,
  type MediaSortField,
  SortOrder,
  type MediaAsset,
  type MediaType,
  type PaginatedMediaAssets,
  type StorageUsage,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { useMediaStore } from '@/stores/mediaStore';
import { useWorkflowProgressStore } from '@/stores/workflowProgressStore';
import {
  deleteMedia,
  getStorageUsage,
  listMedia,
  type ListMediaFilter,
} from '@/lib/media-api';
import {
  removeFromInfinitePages,
  usePrefixOptimisticListMutation,
  type PrefixOptimisticListMutationContext,
} from '@/hooks/useOptimisticListMutation';

/**
 * Filters that participate in the list query key. Search is debounced by
 * the page before it lands here, so a key change is a deliberate refetch
 * (not a keystroke). `pageSize` is fixed per page render and folded in so
 * a different page size is a distinct cache entry.
 */
export interface MediaListFilters {
  /** `undefined` = all media types (no `mediaType` query param). */
  readonly mediaType?: MediaType;
  /** Server-side ordering for every loaded page. */
  readonly sortBy?: MediaSortField;
  readonly sortOrder?: SortOrder;
  /** Trimmed, debounced free-text search, or `undefined` when empty. */
  readonly search?: string;
  /** Server page size; the page uses 48. */
  readonly pageSize: number;
  /**
   * Folder scope (media-folders RFC). `undefined` ⇒ all media across every
   * folder; the literal `'root'` ⇒ only root-level (un-foldered) entries; a
   * folder UUID ⇒ that folder's direct children. Part of the query key so a
   * folder change is a clean refetch and a distinct cache entry.
   */
  readonly folderId?: string;
}

/**
 * Query-key factory. `all(orgId)` is the cluster root every mutation
 * invalidates; `list`/`detail`/`usage` narrow underneath it. Including
 * `orgId` makes org-switch invalidation automatic via `queryClient.clear()`.
 */
export const mediaKeys = {
  all: (orgId: string | null) => ['media', orgId] as const,
  /**
   * Prefix shared by every cached `list` key regardless of filter tuple
   * (mediaType/search/folderId/pageSize) — matches `list()`'s own key
   * shape one segment short of `filters`, so a `getQueriesData`/
   * `setQueriesData` call keyed on this prefix sweeps every cached filter
   * combination without also matching `detail`/`usage` entries (Phase 4
   * #3 follow-up, ADR 191 — see `useDeleteMedia`).
   */
  listAll: (orgId: string | null) => [...mediaKeys.all(orgId), 'list'] as const,
  list: (orgId: string | null, filters: MediaListFilters) =>
    [...mediaKeys.all(orgId), 'list', filters] as const,
  detail: (orgId: string | null, id: string) =>
    [...mediaKeys.all(orgId), 'detail', id] as const,
  usage: (orgId: string | null) =>
    [...mediaKeys.all(orgId), 'usage'] as const,
};

/** A page-page worth of media plus the cursor to fetch the next page. */
export type MediaPage = PaginatedMediaAssets;

/** Flatten an infinite-query result into the ordered asset list. */
export function flattenMediaPages(
  data: InfiniteData<MediaPage> | undefined,
): MediaAsset[] {
  if (!data) return [];
  return data.pages.flatMap((page) => page.data);
}

/** True when at least one asset is still being processed by the worker. */
function hasProcessingAsset(assets: ReadonlyArray<MediaAsset>): boolean {
  return assets.some((a) => a.status === MediaAssetStatus.PROCESSING);
}

/**
 * Cursor-paginated media list for the active org.
 *
 * - `useInfiniteQuery`: each page is a `PaginatedMediaAssets`; the next
 *   page param is the previous page's `meta.nextCursor` (null ⇒ no more).
 * - `processing → ready` flips arrive via the dashboard socket's
 *   `media:status` event (useScreensSocket invalidates these queries); a
 *   slow 15 s `refetchInterval` remains as a fallback while any LOADED
 *   asset is still `processing`, and stops once none are.
 * - The flattened result is mirrored into `mediaStore` so passive
 *   out-of-cluster readers (tour context, picker upserts) stay coherent.
 */
export function useMediaList(
  filters: MediaListFilters,
  /**
   * Optional gate (additive). Defaults to `true`, preserving the existing
   * `enabled: !!orgId` behaviour. A consumer can pass `false` to keep the
   * hook mounted (rules of hooks) while suppressing the fetch — used by the
   * media picker to disable the tenant query when it is sourcing from the
   * admin endpoint instead.
   */
  enabled: boolean = true,
): UseInfiniteQueryResult<InfiniteData<MediaPage>, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);

  const query = useInfiniteQuery<
    MediaPage,
    Error,
    InfiniteData<MediaPage>,
    ReturnType<typeof mediaKeys.list>,
    string | undefined
  >({
    queryKey: mediaKeys.list(orgId, filters),
    queryFn: ({ pageParam }) => {
      const filter: ListMediaFilter = {
        pageSize: filters.pageSize,
        ...(filters.mediaType ? { mediaType: filters.mediaType } : {}),
        ...(filters.sortBy ? { sortBy: filters.sortBy } : {}),
        ...(filters.sortOrder ? { sortOrder: filters.sortOrder } : {}),
        ...(filters.search ? { q: filters.search } : {}),
        ...(filters.folderId ? { folderId: filters.folderId } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      };
      return listMedia(filter);
    },
    initialPageParam: undefined,
    getNextPageParam: (lastPage) => lastPage.meta.nextCursor ?? undefined,
    enabled: enabled && !!orgId,
    staleTime: 30_000,
    // The `media:status` dashboard-socket event (useScreensSocket) is the
    // primary "processing finished" signal now; this slow poll is only a
    // fallback for a dropped socket. Still gated on something actually
    // being mid-processing.
    refetchInterval: (q) =>
      hasProcessingAsset(flattenMediaPages(q.state.data)) ? 15_000 : false,
  });

  // Mirror the flattened pages into the legacy store so passive readers
  // (sidebar tour count, picker) see the same data the page sees. Keyed on
  // the data reference so it only runs when a fetch actually changed it.
  const data = query.data;
  useEffect(() => {
    const assets = flattenMediaPages(data);
    const lastPage = data?.pages.at(-1);
    const nextCursor = lastPage?.meta.nextCursor ?? null;
    useMediaStore.getState().setAssets(assets, nextCursor);
  }, [data]);

  return query;
}

/**
 * Live storage-usage gauge for the active org. Owned by the media cluster
 * (the dashboard cluster reads the SAME figure). Mirrors into the store on
 * success so the sidebar caption and dashboard stat card — both passive
 * `mediaStore` readers — refresh without their own fetch.
 */
export function useStorageUsage(): UseQueryResult<StorageUsage, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);

  const query = useQuery<StorageUsage, Error>({
    queryKey: mediaKeys.usage(orgId),
    queryFn: getStorageUsage,
    enabled: !!orgId,
    staleTime: 30_000,
  });

  const usage = query.data;
  useEffect(() => {
    if (usage) {
      useMediaStore.getState().setUsage(usage);
    }
  }, [usage]);

  return query;
}

/**
 * Delete a single media asset. The row is patched out of EVERY cached list
 * query the instant the mutation fires — not just the currently-active
 * mediaType/search/folderId tuple — via {@link usePrefixOptimisticListMutation}
 * keyed on `mediaKeys.listAll(orgId)`, restored on rejection, then the whole
 * media cluster (list + usage) is invalidated on settle so the storage gauge
 * recomputes.
 *
 * The media page's own delete flow (Phase 4 #3, ADR 191) fires the SAME
 * `mediaKeys.listAll` patch eagerly, at click time, via
 * `patchQueriesByPrefix` — undo needs the row gone from every cached tuple
 * before this mutation's `mutateAsync` ever runs, since that only happens
 * once the undo window lapses. By the time `commit` reaches this hook the
 * row is already gone everywhere, so this mutation's own optimistic patch
 * is a harmless no-op; its rollback-to-`previous` on a delayed failure is
 * likewise a no-op (the caller's own `onCommitError` invalidates to
 * reconcile from server truth instead).
 */
export function useDeleteMedia(): UseMutationResult<
  void,
  Error,
  string,
  PrefixOptimisticListMutationContext<InfiniteData<MediaPage>>
> {
  const orgId = useAuthStore((s) => s.activeOrgId);

  return usePrefixOptimisticListMutation<InfiniteData<MediaPage>, string, void>({
    queryKeyPrefix: mediaKeys.listAll(orgId),
    mutationFn: (id: string) => deleteMedia(id),
    updater: (data, id) => removeFromInfinitePages<MediaAsset, MediaPage>(id, data),
    onSuccessExtra: (_result, id) => {
      // Keep the legacy store in lock-step for passive readers, bump the
      // workflow stepper's generation so it stops waiting on its 60s TTL.
      useMediaStore.getState().removeAsset(id);
      useWorkflowProgressStore.getState().bumpGeneration();
    },
    invalidateKey: mediaKeys.all(orgId),
  });
}

/**
 * Imperatively refresh the media cluster (list + usage) for the active
 * org. Used after side-channel mutations that aren't a `useMutation`
 * here — direct stream/embed/upload dialogs that already upsert the
 * store — so the page's query becomes the source of truth again.
 */
export function useInvalidateMedia(): () => Promise<void> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return () => qc.invalidateQueries({ queryKey: mediaKeys.all(orgId) });
}
