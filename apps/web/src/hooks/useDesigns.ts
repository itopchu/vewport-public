'use client';

/**
 * TanStack Query hooks for the `/designs` cluster (P1 #1 migration).
 *
 * Replaces the bespoke `useEffect` + Zustand-store fetch block the list
 * page used to carry. The list is cursor-paginated, so it rides
 * `useInfiniteQuery` with `getNextPageParam` derived from the envelope's
 * `nextCursor`; the single-design detail view is a plain keyed `useQuery`.
 *
 * Every cache key includes the active org id (read from `useAuthStore`)
 * so an org switch produces a brand-new key namespace and the
 * `queryClient.clear()` wired in the dashboard layout is sufficient to
 * drop the prior org's rows — no cross-tenant content can survive a
 * switch. Reads are gated on a non-null org id via `enabled`.
 *
 * The server-side `status` filter participates in the list key (a
 * different tab is a different server set); `search` and tag filtering
 * stay client-side over the loaded pages, so they are NOT part of the
 * key. Genuine UI state (dialog open, tab selection, search text) stays
 * in component `useState`; only the server cache moves here.
 *
 * NOTE: `designsStore` is intentionally left in place — `CreateDesignDialog`,
 * `useDesignLoader`, and `resetDomainStores` still read/write it. Its
 * `setDesigns`/`appendDesigns` actions become dead once the list page stops
 * calling them (flagged for a follow-up delete after the other readers are
 * verified). Re-pointing the live-socket optimistic updates onto
 * `qc.setQueryData` is a separate later phase.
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
  BulkResult,
  Design,
  DesignsListPage,
  DesignStatus,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { useWorkflowProgressStore } from '@/stores/workflowProgressStore';
import { track } from '@/lib/analytics';
import {
  bulkDesigns,
  createDesign,
  deleteDesign,
  getDesign,
  listDesigns,
  updateDesign,
  type BulkDesignsPayload,
  type CreateDesignPayload,
  type UpdateDesignPayload,
} from '@/lib/designs-api';
import {
  removeFromInfinitePages,
  usePrefixOptimisticListMutation,
  type PrefixOptimisticListMutationContext,
} from '@/hooks/useOptimisticListMutation';

/** Page size requested per designs list fetch. */
export const DESIGNS_PAGE_SIZE = 24;

/**
 * Filters that participate in the list cache key. Only the server-side
 * `status` filter and the page size belong here — `search` and tag
 * filtering are applied client-side over the loaded pages, so changing
 * them must NOT spawn a new cache entry / refetch.
 */
export interface DesignsListFilters {
  /** Server-side status tab; `undefined` means "all statuses". */
  status?: DesignStatus;
  pageSize?: number;
}

/**
 * Query-key factory. `all` is the cluster root every mutation
 * invalidates; `list`/`detail` derive from it. The active org id is the
 * first segment after the namespace so an org switch yields a disjoint
 * key space and `queryClient.clear()` on switch is sufficient.
 */
export const designsKeys = {
  all: (orgId: string | null) => ['designs', orgId] as const,
  /**
   * Prefix shared by every cached `list` key regardless of the `status`
   * tab — matches `list()`'s own key shape one segment short of `filters`,
   * so a `getQueriesData`/`setQueriesData` call keyed on this prefix
   * sweeps every cached status tab without also matching `detail` entries
   * (Phase 4 #3 follow-up, ADR 191 — see `useDeleteDesign`).
   */
  listAll: (orgId: string | null) => [...designsKeys.all(orgId), 'list'] as const,
  list: (orgId: string | null, filters: DesignsListFilters) =>
    [...designsKeys.all(orgId), 'list', filters] as const,
  detail: (orgId: string | null, id: string) =>
    [...designsKeys.all(orgId), 'detail', id] as const,
};

/**
 * Cursor-paginated list of the active org's designs, filtered by status
 * server-side. Wraps `useInfiniteQuery`; `fetchNextPage()` loads the next
 * cursor page and `hasNextPage` reflects a non-null `nextCursor`. Flatten
 * via `data.pages.flatMap((p) => p.data)` at the call site.
 *
 * `refetchOnMount: 'always'` reproduces the page's prior SWR behavior:
 * cached pages paint instantly on a return visit while a silent refresh
 * runs in the background, so a design created in the designer (which
 * writes the store and navigates away) is guaranteed to appear when the
 * operator navigates back to the list.
 */
export function useDesignsInfiniteList(
  filters: DesignsListFilters = {},
): UseInfiniteQueryResult<InfiniteData<DesignsListPage>, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const pageSize = filters.pageSize ?? DESIGNS_PAGE_SIZE;
  const status = filters.status;
  return useInfiniteQuery({
    queryKey: designsKeys.list(orgId, { status, pageSize }),
    queryFn: ({ pageParam }) =>
      listDesigns({
        pageSize,
        status,
        cursor: pageParam ?? undefined,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: !!orgId,
    staleTime: 30_000,
    refetchOnMount: 'always',
  });
}

/**
 * Single design by id. Gated on a non-empty id (a route param can be
 * `''` for one render before it resolves) and a non-null org.
 */
export function useDesign(id: string): UseQueryResult<Design, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: designsKeys.detail(orgId, id),
    queryFn: () => getDesign(id),
    enabled: !!orgId && id.length > 0,
    staleTime: 30_000,
  });
}

/**
 * Create a design. The create dialog navigates straight into the new
 * design's editor route on success, so the list isn't shown again until a
 * remount — but we still invalidate the cluster root so a back-navigation
 * paints the fresh list.
 */
export function useCreateDesign(): UseMutationResult<
  Design,
  Error,
  CreateDesignPayload
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (payload: CreateDesignPayload) => createDesign(payload),
    onSuccess: () => {
      useWorkflowProgressStore.getState().bumpGeneration();
      void qc.invalidateQueries({ queryKey: designsKeys.all(orgId) });
      track('design_created');
    },
  });
}

/** Arguments for an update mutation: the design id plus the PATCH body. */
export interface UpdateDesignArgs {
  id: string;
  payload: UpdateDesignPayload;
}

/**
 * Partially update a design's metadata (name/description/tags). On success
 * the returned row is written straight into the detail cache so an open
 * detail view reflects the save without a refetch round-trip, and the
 * cluster root is invalidated so the list's name/tags catch up.
 */
export function useUpdateDesign(): UseMutationResult<
  Design,
  Error,
  UpdateDesignArgs
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: ({ id, payload }: UpdateDesignArgs) => updateDesign(id, payload),
    onSuccess: (saved) => {
      qc.setQueryData(designsKeys.detail(orgId, saved.id), saved);
      void qc.invalidateQueries({ queryKey: designsKeys.all(orgId) });
    },
  });
}

/**
 * Delete a design. The row is patched out of EVERY cached status tab the
 * instant the mutation fires — not just the currently-active `status`
 * filter — via {@link usePrefixOptimisticListMutation} keyed on
 * `designsKeys.listAll(orgId)`, restored on rejection, then the cluster
 * root is invalidated on settle.
 *
 * `DesignActionsMenu` (Phase 4 #3, ADR 191) fires the SAME
 * `designsKeys.listAll` patch eagerly, at click time, via
 * `patchQueriesByPrefix` — undo needs the row gone from every cached tab
 * before this mutation's `mutateAsync` ever runs, since that only happens
 * once the undo window lapses. By the time `commit` reaches this hook the
 * row is already gone everywhere, so this mutation's own optimistic patch
 * is a harmless no-op; its rollback-to-`previous` on a delayed failure is
 * likewise a no-op (the caller's own `onCommitError` invalidates to
 * reconcile from server truth instead).
 */
export function useDeleteDesign(): UseMutationResult<
  void,
  Error,
  string,
  PrefixOptimisticListMutationContext<InfiniteData<DesignsListPage>>
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return usePrefixOptimisticListMutation<InfiniteData<DesignsListPage>, string, void>({
    queryKeyPrefix: designsKeys.listAll(orgId),
    mutationFn: (id: string) => deleteDesign(id),
    updater: (data, id) => removeFromInfinitePages<Design, DesignsListPage>(id, data),
    onSuccessExtra: () => {
      useWorkflowProgressStore.getState().bumpGeneration();
    },
    invalidateKey: designsKeys.all(orgId),
  });
}

/**
 * Apply a bulk action (publish / delete) to a batch of designs. Publish
 * flips status and delete drops rows, so the loaded set must be replaced —
 * invalidate the cluster root on success. The per-id success/failure
 * breakdown is returned to the caller to drive the partial-result toast.
 */
export function useBulkDesigns(): UseMutationResult<
  BulkResult,
  Error,
  BulkDesignsPayload
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (payload: BulkDesignsPayload) => bulkDesigns(payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: designsKeys.all(orgId) });
    },
  });
}
