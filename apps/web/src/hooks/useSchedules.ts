'use client';

/**
 * TanStack Query hooks for the `/schedules` cluster (P1 #1 migration).
 *
 * Replaces the previous `useEffect` + `useSchedulesStore` data-fetch wiring on
 * the schedules list and detail pages. Every query key is scoped to the active
 * org id (read from `authStore`) so an org switch invalidates automatically and
 * the `queryClient.clear()` already wired into the dashboard shell is a
 * sufficient flush — no foreign-org rows can survive a switch.
 *
 * Pagination: the schedules REST surface is cursor-paginated, but the list page
 * has never exposed a "load more" control — it renders the first page of up to
 * 100 rows and filters client-side. We preserve that exact behavior here by
 * requesting `pageSize: 100` and returning the `data` array; the `nextCursor`
 * is intentionally not paged through. Swap to `useInfiniteQuery` if/when a
 * load-more affordance lands.
 *
 * Cross-cluster reads: the create dialog (list page) and the editor (detail
 * page) need the org's screens + playlists to populate their target/content
 * selectors. Those live in other clusters' api modules, but the migration brief
 * scopes edits to this cluster's files only — so the thin org-keyed wrappers
 * for them live HERE rather than touching the screens/playlists clusters.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import type {
  Playlist,
  Screen,
  ScheduleOccupancy,
  ScheduleRule,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { useWorkflowProgressStore } from '@/stores/workflowProgressStore';
import {
  createSchedule,
  deleteSchedule,
  getSchedule,
  getScheduleOccupancy,
  listSchedules,
  updateSchedule,
  type CreateScheduleBody,
  type ListSchedulesResponse,
} from '@/lib/schedules-api';
import { listPlaylists } from '@/lib/playlists-api';
import { listScreens } from '@/lib/screens-api';
import { listGroups, type ScreenGroupListItem } from '@/lib/screen-groups-api';
import {
  useOptimisticListMutation,
  type OptimisticListMutationContext,
} from '@/hooks/useOptimisticListMutation';

/** Max rows pulled in one list request (matches the legacy page behavior). */
const SCHEDULES_PAGE_SIZE = 100;

/**
 * Query-key factory. `activeOrgId` is the first segment of every key so an org
 * switch (or `queryClient.clear()`) automatically drops the prior org's cache.
 */
export const schedulesKeys = {
  all: (orgId: string | null) => ['schedules', orgId] as const,
  list: (orgId: string | null) =>
    [...schedulesKeys.all(orgId), 'list'] as const,
  detail: (orgId: string | null, id: string) =>
    [...schedulesKeys.all(orgId), 'detail', id] as const,
  /** Resolved weekly occupancy for one screen + week (calendar view). */
  occupancy: (orgId: string | null, screenId: string, weekStart: string) =>
    [...schedulesKeys.all(orgId), 'occupancy', screenId, weekStart] as const,
  /** Cross-cluster option lists used by the schedule forms. */
  screenOptions: (orgId: string | null) =>
    [...schedulesKeys.all(orgId), 'screen-options'] as const,
  groupOptions: (orgId: string | null) =>
    [...schedulesKeys.all(orgId), 'group-options'] as const,
  playlistOptions: (orgId: string | null) =>
    [...schedulesKeys.all(orgId), 'playlist-options'] as const,
};

/** A `{ id, name }` projection used by the target/content selectors. */
export interface ScheduleSelectOption {
  id: string;
  name: string;
}

/** Newest-updated-first, matching the legacy store's `useSchedulesList` sort. */
function sortByUpdatedDesc(items: ScheduleRule[]): ScheduleRule[] {
  return [...items].sort(
    (a, b) =>
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
}

/**
 * List the active org's schedules (first page of {@link SCHEDULES_PAGE_SIZE}),
 * sorted newest-updated-first. Gated on a non-null `activeOrgId`.
 */
export function useSchedulesList(): UseQueryResult<ScheduleRule[]> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: schedulesKeys.list(orgId),
    queryFn: () => listSchedules({ pageSize: SCHEDULES_PAGE_SIZE }),
    enabled: !!orgId,
    staleTime: 30_000,
    select: (res) => sortByUpdatedDesc(res.data),
  });
}

/** Fetch a single schedule by id. Gated on a non-empty id + active org. */
export function useSchedule(
  id: string | null | undefined,
): UseQueryResult<ScheduleRule> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: schedulesKeys.detail(orgId, id ?? ''),
    queryFn: () => getSchedule(id ?? ''),
    enabled: !!orgId && !!id,
    staleTime: 30_000,
  });
}

/**
 * Resolved weekly occupancy for one screen (calendar view). Gated on a non-
 * empty `screenId` + `weekStart` so switching the screen selector or paging
 * weeks refetches, and an org switch drops it with the cluster root. Returns
 * the winning segments per day exactly as players resolve them.
 */
export function useScheduleOccupancy(
  screenId: string | null | undefined,
  weekStart: string,
): UseQueryResult<ScheduleOccupancy> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: schedulesKeys.occupancy(orgId, screenId ?? '', weekStart),
    queryFn: () => getScheduleOccupancy(screenId ?? '', weekStart),
    enabled: !!orgId && !!screenId && !!weekStart,
    staleTime: 30_000,
  });
}

/**
 * Org's screens projected to `{ id, name }` for the schedule target selector.
 * Keyed under the schedules cluster so it clears with the rest on org switch.
 */
export function useScheduleScreenOptions(): UseQueryResult<
  ScheduleSelectOption[]
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: schedulesKeys.screenOptions(orgId),
    queryFn: () => listScreens(),
    enabled: !!orgId,
    staleTime: 30_000,
    select: (screens: Screen[]) =>
      screens.map((s) => ({ id: s.id, name: s.name })),
  });
}

/**
 * Org's screen groups projected to `{ id, name }` for the schedule target
 * selector when the operator picks the SCREEN_GROUP target type. Keyed under
 * the schedules cluster (like {@link useScheduleScreenOptions}) so it clears
 * with the rest on an org switch.
 */
export function useScheduleGroupOptions(): UseQueryResult<
  ScheduleSelectOption[]
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: schedulesKeys.groupOptions(orgId),
    queryFn: () => listGroups(),
    enabled: !!orgId,
    staleTime: 30_000,
    select: (groups: ScreenGroupListItem[]) =>
      groups.map((g) => ({ id: g.id, name: g.name })),
  });
}

/**
 * Org's playlists projected to `{ id, name }` for the schedule content
 * selector. First page of {@link SCHEDULES_PAGE_SIZE} (mirrors the legacy
 * `listPlaylists({ pageSize: 100 })` call the forms made directly).
 */
export function useSchedulePlaylistOptions(): UseQueryResult<
  ScheduleSelectOption[]
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: schedulesKeys.playlistOptions(orgId),
    queryFn: () => listPlaylists({ pageSize: SCHEDULES_PAGE_SIZE }),
    enabled: !!orgId,
    staleTime: 30_000,
    select: (res): ScheduleSelectOption[] =>
      res.data.map((p: Playlist) => ({ id: p.id, name: p.name })),
  });
}

/**
 * Create a schedule. Bumps the workflow-stepper generation (schedules is
 * one of the 6 tracked build-flow stages) so the stepper stops waiting on
 * its 60s TTL, then invalidates the cluster so the list refetches.
 */
export function useCreateSchedule(): UseMutationResult<
  ScheduleRule,
  unknown,
  CreateScheduleBody
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (body: CreateScheduleBody) => createSchedule(body),
    onSuccess: () => {
      useWorkflowProgressStore.getState().bumpGeneration();
      void qc.invalidateQueries({ queryKey: schedulesKeys.all(orgId) });
    },
  });
}

export interface UpdateScheduleVars {
  id: string;
  body: Partial<CreateScheduleBody>;
}

/** Update a schedule, then invalidate the cluster (list + this detail). */
export function useUpdateSchedule(): UseMutationResult<
  ScheduleRule,
  unknown,
  UpdateScheduleVars
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: ({ id, body }: UpdateScheduleVars) => updateSchedule(id, body),
    onSuccess: (updated) => {
      // Seed the detail cache with the fresh row so the editor reflects the
      // saved state immediately, then invalidate the cluster root so the list
      // re-orders/refetches.
      qc.setQueryData(schedulesKeys.detail(orgId, updated.id), updated);
      void qc.invalidateQueries({ queryKey: schedulesKeys.all(orgId) });
    },
  });
}

/**
 * Delete a schedule. The list's single cached page is patched the instant
 * the mutation fires (restored on error), the workflow-stepper generation
 * is bumped on success, and the cluster is invalidated on settle so the
 * list re-converges with the server.
 */
export function useDeleteSchedule(): UseMutationResult<
  void,
  Error,
  string,
  OptimisticListMutationContext<ListSchedulesResponse>
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const key = schedulesKeys.list(orgId);
  return useOptimisticListMutation<ListSchedulesResponse, string, void>({
    queryKey: key,
    mutationFn: (id: string) => deleteSchedule(id),
    updater: (previous, id) =>
      previous
        ? { ...previous, data: previous.data.filter((row) => row.id !== id) }
        : previous,
    onSuccessExtra: () => {
      useWorkflowProgressStore.getState().bumpGeneration();
    },
    invalidateKey: schedulesKeys.all(orgId),
  });
}
