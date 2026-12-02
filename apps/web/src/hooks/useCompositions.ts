'use client';

/**
 * P1 #1 — TanStack-Query migration for the compositions cluster.
 *
 * This hook owns the *fetch lifecycle* for the `/compositions` list
 * surface (loading / error / refetch / org-keyed invalidation) so the
 * list page no longer hand-rolls a `useEffect` + `useState` fetch block.
 *
 * Why it still feeds the Zustand store:
 * The rendered list, the create dialog (`CreateCompositionDialog`), the
 * per-item actions menu (`CompositionActionsMenu`) and the editor
 * (`CompositionEditor`) all read/write `useCompositionsStore` today.
 * Those writers (`upsertComposition` / `removeComposition`) are out of
 * scope for this mechanical migration, so the store remains the single
 * surface the list renders from. The query therefore *hydrates* the
 * store on each successful page (`setCompositions` / `appendCompositions`)
 * exactly as the old effect did, instead of bypassing it — that keeps
 * optimistic create / duplicate / delete reflecting in the list with
 * zero edits to those components. A later phase can re-point those
 * writers at `queryClient.setQueryData` and drop the store entirely.
 *
 * Org isolation: every query key includes the active org id (from
 * `useAuthStore`). An org switch changes the key — and `queryClient.clear()`
 * in the dashboard layout drops the prior org's cache — so the list
 * refetches cleanly against the new tenant with no cross-org bleed.
 */

import { useEffect } from 'react';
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
  Composition,
  CompositionsListPage,
} from '@vewport/shared-types';
import {
  createComposition,
  deleteComposition,
  duplicateComposition,
  getComposition,
  listCompositions,
  type CreateCompositionPayload,
  type DuplicateCompositionPayload,
  type ListCompositionsParams,
} from '@/lib/compositions-api';
import { useAuthStore } from '@/stores/authStore';
import { useCompositionsStore } from '@/stores/compositionsStore';
import { useWorkflowProgressStore } from '@/stores/workflowProgressStore';

/** Page size for the keyset-paged compositions list (mirrors the page). */
export const COMPOSITIONS_PAGE_SIZE = 24;

/**
 * Server-side filters that participate in the query key. `pageSize` is
 * fixed per page and `cursor` is owned by `useInfiniteQuery`'s page-param,
 * so neither belongs in the key — only the inputs that change the *result
 * set* do.
 */
export interface CompositionsListFilters {
  status?: ListCompositionsParams['status'];
  search?: string;
  includeAuto?: boolean;
}

/**
 * Query-key factory. Always rooted on the active org id so an org switch
 * changes every key under the cluster and `queryClient.clear()` in the
 * dashboard layout is sufficient to evict stale-tenant data.
 */
export const compositionsKeys = {
  all: (orgId: string | null) => ['compositions', orgId] as const,
  list: (orgId: string | null, filters: CompositionsListFilters) =>
    [...compositionsKeys.all(orgId), 'list', filters] as const,
  detail: (orgId: string | null, id: string) =>
    [...compositionsKeys.all(orgId), 'detail', id] as const,
};

/**
 * Infinite (keyset-paged) list query for the compositions cluster.
 *
 * Pages through the api's `nextCursor`; `getNextPageParam` returns the
 * cursor (or `undefined` to stop, which TanStack reads as "no more pages").
 * The query is gated on a present `activeOrgId` so it never fires before
 * the org is known.
 *
 * Side effect: mirrors each loaded page into `useCompositionsStore` so the
 * rendered list and the out-of-scope optimistic writers share one source
 * of truth (see file header). The mirror runs in an effect keyed off the
 * fetched pages — never during render — so it can't violate React's
 * render purity rules.
 */
export function useCompositionsListQuery(
  filters: CompositionsListFilters = {},
): UseInfiniteQueryResult<InfiniteData<CompositionsListPage>, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const setCompositions = useCompositionsStore((s) => s.setCompositions);
  const appendCompositions = useCompositionsStore((s) => s.appendCompositions);

  const query = useInfiniteQuery<
    CompositionsListPage,
    Error,
    InfiniteData<CompositionsListPage>,
    ReturnType<typeof compositionsKeys.list>,
    string | undefined
  >({
    queryKey: compositionsKeys.list(orgId, filters),
    queryFn: ({ pageParam }) =>
      listCompositions({
        pageSize: COMPOSITIONS_PAGE_SIZE,
        cursor: pageParam,
        status: filters.status,
        search: filters.search,
        includeAuto: filters.includeAuto,
      }),
    initialPageParam: undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: !!orgId,
    staleTime: 30_000,
  });

  // Hydrate the Zustand store from the query result. The first page
  // *replaces* the store (a fresh fetch / refetch / org switch resets the
  // list); subsequent pages *append*. We derive both from the same
  // `query.data.pages` array so the store always matches what the query
  // believes it has loaded.
  const pages = query.data?.pages;
  useEffect(() => {
    const first = pages?.[0];
    if (!first) return;
    setCompositions(first.data, first.nextCursor ?? null);
    for (let i = 1; i < pages.length; i += 1) {
      const page = pages[i];
      if (!page) continue;
      appendCompositions(page.data, page.nextCursor ?? null);
    }
  }, [pages, setCompositions, appendCompositions]);

  return query;
}

/**
 * Detail query for a single composition. Gated on a non-empty id (and a
 * present org). Used by detail surfaces that want server truth rather than
 * the list-cached row.
 */
export function useComposition(
  id: string,
): UseQueryResult<Composition, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<Composition, Error>({
    queryKey: compositionsKeys.detail(orgId, id),
    queryFn: () => getComposition(id),
    enabled: !!orgId && id.length > 0,
    staleTime: 30_000,
  });
}

/**
 * Create mutation. On success, invalidates the cluster root key so the
 * list refetches against the server (and re-hydrates the store). Callers
 * own their own toasts / navigation — this only owns cache coherence.
 */
export function useCreateComposition(): UseMutationResult<
  Composition,
  Error,
  CreateCompositionPayload
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation<Composition, Error, CreateCompositionPayload>({
    mutationFn: (payload) => createComposition(payload),
    onSuccess: () => {
      useWorkflowProgressStore.getState().bumpGeneration();
      void qc.invalidateQueries({ queryKey: compositionsKeys.all(orgId) });
    },
  });
}

/** Duplicate mutation — same cache-coherence contract as create; also a net
 *  new composition, so it bumps the workflow-stepper generation too. */
export function useDuplicateComposition(): UseMutationResult<
  Composition,
  Error,
  { id: string; payload?: DuplicateCompositionPayload }
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation<
    Composition,
    Error,
    { id: string; payload?: DuplicateCompositionPayload }
  >({
    mutationFn: ({ id, payload }) => duplicateComposition(id, payload),
    onSuccess: () => {
      useWorkflowProgressStore.getState().bumpGeneration();
      void qc.invalidateQueries({ queryKey: compositionsKeys.all(orgId) });
    },
  });
}

/** Delete mutation — invalidates the cluster root on success. */
export function useDeleteComposition(): UseMutationResult<
  void,
  Error,
  string
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation<void, Error, string>({
    mutationFn: (id) => deleteComposition(id),
    onSuccess: () => {
      useWorkflowProgressStore.getState().bumpGeneration();
      void qc.invalidateQueries({ queryKey: compositionsKeys.all(orgId) });
    },
  });
}
