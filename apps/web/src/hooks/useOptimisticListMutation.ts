'use client';

/**
 * optimisticListMutation — the shared "cancel → snapshot → optimistic-apply
 * → rollback-on-error → invalidate-on-settle" shape, promoted from
 * `useTeam.ts`'s `useRemoveMember` (Phase 4 #4, ADR 191 /
 * `docs/UX_PROGRAM_2026-08.md`). Use it for a list mutation the operator
 * WATCHES — a row the user expects to react the instant they click
 * delete/rename/move, with a clean rollback if the server rejects it.
 *
 * NOT for every `useMutation` in the app: a post-success `setQueryData`
 * write with no rollback need (the common case — see the Phase-4 audit:
 * only team/membership hooks had true rollback before this helper) is
 * still a perfectly fine plain `useMutation`. Reach for this helper when a
 * rendered list needs to feel instant AND survive a failed request without
 * leaving a stale row behind.
 */

import {
  useMutation,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
  type UseMutationResult,
} from '@tanstack/react-query';

export interface OptimisticListMutationConfig<TQueryData, TVars, TData = void> {
  /**
   * The cache entry this mutation optimistically patches. Fixed per hook
   * instantiation (typically closes over the active org id) — a list
   * mutation targets one list, not a key that varies per call.
   */
  queryKey: QueryKey;
  /** The network call. */
  mutationFn: (vars: TVars) => Promise<TData>;
  /**
   * Pure transform applied to the cached data the instant the mutation
   * fires — remove/patch/insert the affected row(s). Receives `undefined`
   * when the cache hasn't been populated yet. May return `undefined` when
   * there is genuinely nothing to patch (mirrors `setQueryData`'s own
   * updater contract).
   */
  updater: (previous: TQueryData | undefined, vars: TVars) => TQueryData | undefined;
  /**
   * Extra work once the server confirms — e.g. reconcile the optimistic
   * row with the server's canonical shape, or mirror into a legacy
   * Zustand store. Runs AFTER the optimistic write.
   */
  onSuccessExtra?: (data: TData, vars: TVars, qc: QueryClient) => void;
  /**
   * Key to invalidate on settle. Defaults to `queryKey`; pass a broader
   * cluster root (e.g. `teamKeys.all(orgId)`) when the mutation affects
   * more than the one cache entry it optimistically patched.
   */
  invalidateKey?: QueryKey;
}

export interface OptimisticListMutationContext<TQueryData> {
  previous: TQueryData | undefined;
}

/**
 * Builds a `useMutation` wired for the optimistic list-row shape. Call it
 * INSIDE a `use<Domain>` hook (it calls `useQueryClient()` itself),
 * passing a `queryKey` already resolved against the active org/tenant.
 */
export function useOptimisticListMutation<TQueryData, TVars, TData = void>(
  config: OptimisticListMutationConfig<TQueryData, TVars, TData>,
): UseMutationResult<TData, Error, TVars, OptimisticListMutationContext<TQueryData>> {
  const qc = useQueryClient();
  const { queryKey, mutationFn, updater, onSuccessExtra, invalidateKey } = config;

  return useMutation<TData, Error, TVars, OptimisticListMutationContext<TQueryData>>({
    mutationFn,
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey });
      const previous = qc.getQueryData<TQueryData>(queryKey);
      qc.setQueryData<TQueryData>(queryKey, updater(previous, vars));
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context) {
        qc.setQueryData<TQueryData>(queryKey, context.previous);
      }
    },
    onSuccess: (data, vars) => {
      onSuccessExtra?.(data, vars, qc);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: invalidateKey ?? queryKey });
    },
  });
}

// ---------------------------------------------------------------------------
// Convenience updaters for the two common cache shapes: a plain id-keyed
// array, and a cursor-paginated `useInfiniteQuery` cache (pages of
// `{ data: TItem[] }`). Compose these inside a hook's `updater` when the
// mutation's target cache is exactly one of these shapes; write a bespoke
// updater otherwise (e.g. a `{ data, meta }` single-page envelope).
// ---------------------------------------------------------------------------

/** Removes the row matching `id` from an id-keyed array. `undefined` input
 *  is treated as an empty list (nothing to remove from). */
export function removeById<TItem extends { id: string }>(
  id: string,
  rows: TItem[] | undefined,
): TItem[] {
  return (rows ?? []).filter((row) => row.id !== id);
}

/** Shallow-patches the row matching `id` in an id-keyed array. */
export function patchById<TItem extends { id: string }>(
  id: string,
  patch: Partial<TItem>,
  rows: TItem[] | undefined,
): TItem[] {
  return (rows ?? []).map((row) => (row.id === id ? { ...row, ...patch } : row));
}

/** Prepends a newly-created row to an id-keyed array. */
export function insertItem<TItem>(item: TItem, rows: TItem[] | undefined): TItem[] {
  return [item, ...(rows ?? [])];
}

/**
 * Removes the row matching `id` from every page of a cursor-paginated
 * `useInfiniteQuery` cache. `undefined` input passes through unchanged —
 * there is nothing loaded yet to patch.
 */
export function removeFromInfinitePages<TItem extends { id: string }, TPage extends { data: TItem[] }>(
  id: string,
  data: InfiniteData<TPage> | undefined,
): InfiniteData<TPage> | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      data: page.data.filter((item) => item.id !== id),
    })),
  };
}

// ---------------------------------------------------------------------------
// Prefix-match variant — for a list whose queryKey is FILTER-keyed (media:
// mediaType/search/folderId; designs/compositions: status/search/includeAuto;
// …), so a single fixed `queryKey` can't target every cached filter
// combination the way {@link useOptimisticListMutation} assumes. Patches
// EVERY cached query matching a key PREFIX instead of one exact key, and
// snapshots `[key, data]` pairs for rollback. Handoff from the Phase 4 #3
// (ADR 191) undo wave — not yet adopted by the media/designs/compositions
// list pages themselves (their delete flows stay `useConfirm`-gated this
// wave; see `docs/UX_PROGRAM_2026-08.md` Phase 4 for the follow-up).
// ---------------------------------------------------------------------------

export interface PrefixOptimisticListMutationConfig<TQueryData, TVars, TData = void> {
  /**
   * The queryKey PREFIX every affected cache entry starts with, e.g.
   * `mediaKeys.all(orgId)` (which every `mediaKeys.list(orgId, filters)`
   * key extends). Every currently-cached query whose key starts with this
   * prefix is patched, regardless of which filter combination produced it.
   */
  queryKeyPrefix: QueryKey;
  mutationFn: (vars: TVars) => Promise<TData>;
  /** Pure transform applied to EACH matching cache entry. Same contract as
   *  {@link OptimisticListMutationConfig.updater}. */
  updater: (previous: TQueryData | undefined, vars: TVars) => TQueryData | undefined;
  onSuccessExtra?: (data: TData, vars: TVars, qc: QueryClient) => void;
  /** Key to invalidate on settle. Defaults to `queryKeyPrefix`. */
  invalidateKey?: QueryKey;
}

/** Snapshot of every `[key, data]` pair a prefix-match patch touched, in
 *  the exact shape `getQueriesData` returns it — passed straight back to
 *  {@link restoreOptimisticSnapshot} for rollback. */
export type PrefixQuerySnapshot<TQueryData> = Array<[QueryKey, TQueryData | undefined]>;

export interface PrefixOptimisticListMutationContext<TQueryData> {
  /** Snapshot of every matched `[key, data]` pair, for rollback on error. */
  previous: PrefixQuerySnapshot<TQueryData>;
}

/**
 * Imperative counterpart to {@link usePrefixOptimisticListMutation}'s own
 * `onMutate` patch, for callers that need the "patch every cached filter
 * tuple" write to fire at UI-interaction time — an undo `apply`
 * (`useUndoableAction`, ADR 191) — rather than at `mutate()` time, which
 * only runs once the undo window lapses (or on unmount flush). Returns the
 * pre-patch snapshot so the caller's `restore` can hand it straight to
 * {@link restoreOptimisticSnapshot}. Does NOT cancel in-flight queries
 * (unlike the hook's own `onMutate`) — an `apply` fires synchronously from a
 * click handler, not from inside a mutation lifecycle.
 */
export function patchQueriesByPrefix<TQueryData, TVars>(
  qc: QueryClient,
  queryKeyPrefix: QueryKey,
  updater: (previous: TQueryData | undefined, vars: TVars) => TQueryData | undefined,
  vars: TVars,
): PrefixQuerySnapshot<TQueryData> {
  const matches = qc.getQueriesData<TQueryData>({ queryKey: queryKeyPrefix });
  for (const [key, data] of matches) {
    qc.setQueryData<TQueryData>(key, updater(data, vars));
  }
  return matches;
}

/** Rolls back every `[key, data]` pair captured by
 *  {@link patchQueriesByPrefix} — the imperative counterpart to an undo
 *  `restore`. */
export function restoreOptimisticSnapshot<TQueryData>(
  qc: QueryClient,
  snapshot: PrefixQuerySnapshot<TQueryData>,
): void {
  for (const [key, data] of snapshot) {
    qc.setQueryData<TQueryData>(key, data);
  }
}

/**
 * Prefix-match sibling of {@link useOptimisticListMutation}. Call it INSIDE
 * a `use<Domain>` hook, passing a queryKey PREFIX (the cluster root, e.g.
 * `mediaKeys.all(orgId)`) rather than one exact list key.
 */
export function usePrefixOptimisticListMutation<TQueryData, TVars, TData = void>(
  config: PrefixOptimisticListMutationConfig<TQueryData, TVars, TData>,
): UseMutationResult<TData, Error, TVars, PrefixOptimisticListMutationContext<TQueryData>> {
  const qc = useQueryClient();
  const { queryKeyPrefix, mutationFn, updater, onSuccessExtra, invalidateKey } = config;

  return useMutation<TData, Error, TVars, PrefixOptimisticListMutationContext<TQueryData>>({
    mutationFn,
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: queryKeyPrefix });
      const previous = patchQueriesByPrefix<TQueryData, TVars>(qc, queryKeyPrefix, updater, vars);
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (!context) return;
      restoreOptimisticSnapshot(qc, context.previous);
    },
    onSuccess: (data, vars) => {
      onSuccessExtra?.(data, vars, qc);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: invalidateKey ?? queryKeyPrefix });
    },
  });
}
