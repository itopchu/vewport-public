'use client';

/**
 * TanStack-Query data-loading hooks for the Screens cluster
 * (`/screens`, `/screens/stats`, `/screens/[id]`, `/screens/groups`).
 *
 * Scale model — why this cluster is shaped the way it is:
 *
 *   The screens list is PAGINATED server-side (`PaginationDto`, pageSize cap
 *   100). Loading every screen into one array does not scale to large fleets
 *   (and silently truncated to 20 rows before this rework). So the list view
 *   uses {@link useScreensInfinite} — an infinite query that pages lazily and
 *   folds each page into the Zustand `screensStore` (the live socket sink) via
 *   `upsertScreens`, so per-row `useScreen` selectors keep re-rendering on
 *   `screen:status` / `screen:content` patches without a refetch.
 *
 *   Counters that must reflect the WHOLE fleet (online/offline tallies, the
 *   "needs attention" badge) come from {@link useScreenStatsQuery} — a single
 *   grouped COUNT(*) — NOT from the loaded rows, which are only a window.
 *
 *   Filters (status / group / search) are pushed to the SERVER (they are
 *   part of the infinite-query key), so filtering is correct across the
 *   whole fleet rather than across the rows that happen to be loaded.
 *
 *   Every query key embeds `activeOrgId`; the dashboard layout clears the cache
 *   + resets the domain stores on org switch, so a switch invalidates cleanly.
 */

import {
  useInfiniteQuery,
  useQuery,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useMemo } from 'react';
import type {
  PaginatedResult,
  Screen,
  ScreenGroup,
  ScreenStatsResult,
  ScreenStatus,
} from '@vewport/shared-types';
import {
  getScreen,
  getScreenStats,
  listAllScreens,
  listScreensPage,
  SCREENS_PAGE_SIZE,
  type CreateScreenResult,
} from '@/lib/screens-api';
import {
  listGroups,
  type ScreenGroupListItem,
} from '@/lib/screen-groups-api';
import { useAuthStore } from '@/stores/authStore';
import { useScreensStore } from '@/stores/screensStore';

// ---------------------------------------------------------------------------
// Filters + query-key factory
//
// The list key embeds the active org id AND the active server-side filters, so
// changing a filter is a distinct cache entry (and refetches from page 1). The
// `all(orgId)` root is the single invalidation handle for the whole cluster.
// ---------------------------------------------------------------------------

export interface ScreensListFilters {
  status?: ScreenStatus;
  groupId?: string;
  /** Restrict to ungrouped screens. Ignored when `groupId` is set. */
  ungrouped?: boolean;
  playlistId?: string;
  search?: string;
}

export const screensKeys = {
  // Screens are ORG-WIDE: keyed on `orgId` only. A site switch must NOT refetch
  // them (a screen's `siteId` is a location tag, not a list filter). The
  // `all(orgId)` root is the single prefix-invalidation handle for the cluster.
  all: (orgId: string | null) => ['screens', orgId] as const,
  list: (orgId: string | null, filters: ScreensListFilters) =>
    [...screensKeys.all(orgId), 'list', filters] as const,
  detail: (orgId: string | null, id: string) =>
    [...screensKeys.all(orgId), 'detail', id] as const,
  stats: (orgId: string | null) =>
    [...screensKeys.all(orgId), 'stats'] as const,
  full: (orgId: string | null) => [...screensKeys.all(orgId), 'full'] as const,
};

// Internal query-key factory — used only within this module's own hooks;
// not exported (mirrors teamKeys' documented rationale in useTeam.ts).
const screenGroupsKeys = {
  all: (orgId: string | null) => ['screen-groups', orgId] as const,
  list: (orgId: string | null) =>
    [...screenGroupsKeys.all(orgId), 'list'] as const,
};

// ---------------------------------------------------------------------------
// Screens list — infinite (lazily paged)
// ---------------------------------------------------------------------------

export interface UseScreensInfiniteResult {
  /** All rows loaded so far, in server order (createdAt DESC), flattened across
   *  pages. The render source for the list; per-row live values still come from
   *  the store via `useScreen`. */
  screens: Screen[];
  /** Total rows matching the current filters across the WHOLE fleet (from the
   *  first page's meta), or null before the first page resolves. */
  total: number | null;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  isFetching: boolean;
  isFetchingNextPage: boolean;
  hasNextPage: boolean;
  fetchNextPage: () => void;
  refetch: () => void;
}

/**
 * Lazily page through the org's screens with server-side filtering. Each page is
 * folded into the screens store so the store-backed selectors stay the live
 * render source for socket patches. The caller virtualizes `screens` and calls
 * `fetchNextPage()` as the user nears the end.
 */
export function useScreensInfinite(
  filters: ScreensListFilters,
): UseScreensInfiniteResult {
  const orgId = useAuthStore((s) => s.activeOrgId);

  const query = useInfiniteQuery<PaginatedResult<Screen>, Error>({
    queryKey: screensKeys.list(orgId, filters),
    initialPageParam: 1,
    queryFn: async ({ pageParam }): Promise<PaginatedResult<Screen>> => {
      const page = await listScreensPage({
        page: pageParam as number,
        pageSize: SCREENS_PAGE_SIZE,
        status: filters.status,
        groupId: filters.groupId,
        ungrouped: filters.ungrouped,
        playlistId: filters.playlistId,
        search: filters.search,
      });
      // Fold into the shared cache: per-row `useScreen` selectors + socket
      // patches read from here.
      useScreensStore.getState().upsertScreens(page.data);
      return page;
    },
    getNextPageParam: (lastPage) => {
      const { page, totalPages } = lastPage.meta;
      return page < totalPages ? page + 1 : undefined;
    },
    enabled: !!orgId,
    staleTime: 30_000,
  });

  const screens = useMemo(
    () => (query.data?.pages ?? []).flatMap((p) => p.data),
    [query.data],
  );

  return {
    screens,
    total: query.data?.pages[0]?.meta.total ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    isFetching: query.isFetching,
    isFetchingNextPage: query.isFetchingNextPage,
    hasNextPage: query.hasNextPage ?? false,
    fetchNextPage: () => {
      void query.fetchNextPage();
    },
    refetch: () => {
      void query.refetch();
    },
  };
}

// ---------------------------------------------------------------------------
// Screens stats — fleet-wide counters (no rows transferred)
// ---------------------------------------------------------------------------

/**
 * Fleet-wide status tally for the active org, accurate at any size. Use for the
 * count strip, online%, and the "needs attention" badge instead of deriving
 * from the (windowed) loaded rows.
 */
export function useScreenStatsQuery(): UseQueryResult<ScreenStatsResult, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: screensKeys.stats(orgId),
    queryFn: () => getScreenStats(),
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

// ---------------------------------------------------------------------------
// Full screen list — for consumers that genuinely need every row
// ---------------------------------------------------------------------------

/**
 * Loads EVERY screen (walking all pages) into the store and returns them. For
 * consumers that need the complete set — pickers, group membership — NOT the
 * main list view (use {@link useScreensInfinite}). Prefer
 * {@link useScreenStatsQuery} when only counts are needed.
 */
export function useAllScreensQuery(): UseQueryResult<Screen[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: screensKeys.full(orgId),
    queryFn: async (): Promise<Screen[]> => {
      const screens = await listAllScreens();
      useScreensStore.getState().upsertScreens(screens);
      return screens;
    },
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

// ---------------------------------------------------------------------------
// Screen detail
// ---------------------------------------------------------------------------

/**
 * Fetches one screen by id-or-slug and upserts it into the store (the detail
 * page reads it back through `useScreen`, which also receives live socket
 * patches). `enabled` gates on a non-empty id and an active org.
 */
export function useScreenQuery(
  idOrSlug: string | undefined,
): UseQueryResult<Screen, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: screensKeys.detail(orgId, idOrSlug ?? ''),
    queryFn: async (): Promise<Screen> => {
      const screen = await getScreen(idOrSlug as string);
      useScreensStore.getState().upsertScreen(screen);
      return screen;
    },
    enabled: !!orgId && !!idOrSlug,
    staleTime: 30_000,
  });
}

// ---------------------------------------------------------------------------
// Screen groups list
// ---------------------------------------------------------------------------

/**
 * Coerces the lightweight group list item (no `screenIds`) into the full
 * `ScreenGroup` shape the store expects. Screen counts come from the
 * `screenCount` field separately (the pages read them off the raw list items).
 */
function toScreenGroup(item: ScreenGroupListItem): ScreenGroup {
  return {
    id: item.id,
    organizationId: item.organizationId,
    name: item.name,
    description: item.description,
    screenIds: [],
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

/**
 * Fetches the org's screen groups and seeds the store (`useGroupsList` reads
 * them back; the Settings tab + AddScreenModal + GroupAssignPopover also select
 * from there). The raw list items are returned as the query data so the groups
 * page can derive its `screenCount`-by-id map without a second source of truth.
 */
export function useScreenGroupsQuery(): UseQueryResult<
  ScreenGroupListItem[],
  Error
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: screenGroupsKeys.list(orgId),
    queryFn: async (): Promise<ScreenGroupListItem[]> => {
      const items = await listGroups();
      useScreensStore.getState().setGroups(items.map(toScreenGroup));
      return items;
    },
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

// Re-export so detail-page callers needing the create result shape can pull
// it from the cluster hook module rather than reaching into the api layer.
export type { CreateScreenResult };
