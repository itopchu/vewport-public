'use client';

/**
 * P1 #1 — TanStack-Query hooks for the analytics cluster.
 *
 * Replaces the per-page `useEffect`+`useState` fetch blocks (and the
 * `analyticsStore.setUptime` write-through) on:
 *   - `/analytics`                     → {@link useAnalyticsOverview}
 *   - `/analytics/proof-of-play`       → {@link useProofOfPlay} + {@link useProofOfPlayFilterOptions}
 *   - `/analytics/screens/[id]`        → {@link useScreenAnalyticsDetail}
 *
 * Every query key is prefixed with the active org id so an org switch (which
 * triggers `queryClient.clear()` in the dashboard layout) invalidates the
 * cluster automatically and a remount refetches against the new tenant.
 *
 * These are all read-only report surfaces — there are no mutations and no DB
 * schema changes, so no migration accompanies this file.
 *
 * NOTE on ownership: `getDashboardStats` / `analyticsStore.setDashboard`
 * is shared with the dashboard cluster and is intentionally NOT migrated
 * here — that hook belongs to the dashboard cluster's own query-hook file.
 */

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type {
  InfiniteData,
  UseInfiniteQueryResult,
  UseQueryResult,
} from '@tanstack/react-query';
import type {
  Design,
  PlayEvent,
  Screen,
  ScreenUptimeSummary,
} from '@vewport/shared-types';
import {
  getProofOfPlay,
  getScreenUptime,
  type ProofOfPlayPage,
  type ProofOfPlayQuery,
} from '@/lib/analytics-api';
import { getScreen, listScreens } from '@/lib/screens-api';
import { listDesigns } from '@/lib/designs-api';
import { useAuthStore } from '@/stores/authStore';

/**
 * One screen paired with its uptime summary. `uptimePercent` is `null` when
 * the per-screen uptime fetch failed (we never let one bad screen break the
 * whole overview — mirrors the original page's per-screen `try/catch`).
 */
export interface ScreenWithUptime {
  screen: Screen;
  uptimePercent: number | null;
}

/** Shape returned by {@link useAnalyticsOverview}. */
export interface AnalyticsOverview {
  recent: PlayEvent[];
  screens: ScreenWithUptime[];
}

/** Filter dropdown options for the proof-of-play page. */
export interface ProofOfPlayFilterOptions {
  screens: Screen[];
  designs: Design[];
}

/** Combined per-screen analytics detail. */
export interface ScreenAnalyticsDetail {
  screen: Screen;
  uptime: ScreenUptimeSummary;
  events: PlayEvent[];
}

/**
 * Filters that uniquely identify a per-screen detail query. `from`/`to` are
 * the raw `<input type="date">` values (`''` when unset).
 */
export interface ScreenAnalyticsRange {
  from: string;
  to: string;
}

/**
 * Proof-of-play filter inputs as held by the page (raw form values, before
 * ISO normalization). Included verbatim in the query key so changing any
 * field re-runs the infinite query from page one.
 */
export interface ProofOfPlayFilters {
  from: string;
  to: string;
  screenId: string;
  designId: string;
}

/** Max screens we fan out uptime requests for, matching the original page. */
const OVERVIEW_UPTIME_CAP = 25;

/** Page size for the overview's recent-plays preview. */
const OVERVIEW_RECENT_PAGE_SIZE = 50;

/** Page size for the paginated proof-of-play feed. */
const PROOF_OF_PLAY_PAGE_SIZE = 100;

/** Page size for the per-screen detail plays table. */
const SCREEN_DETAIL_PAGE_SIZE = 100;

/** Page size for the filter design dropdown. */
const FILTER_DESIGNS_PAGE_SIZE = 100;

/**
 * Query-key factory. `all` is the cluster root used for blanket
 * invalidation; every other key extends it so it is sufficient to
 * invalidate `analyticsKeys.all(orgId)` to clear the whole cluster.
 */
const analyticsKeys = {
  all: (orgId: string | null) => ['analytics', orgId] as const,
  overview: (orgId: string | null) =>
    [...analyticsKeys.all(orgId), 'overview'] as const,
  filterOptions: (orgId: string | null) =>
    [...analyticsKeys.all(orgId), 'filter-options'] as const,
  proofOfPlay: (orgId: string | null, filters: ProofOfPlayFilters) =>
    [...analyticsKeys.all(orgId), 'proof-of-play', filters] as const,
  screenDetail: (
    orgId: string | null,
    screenId: string,
    range: ScreenAnalyticsRange,
  ) => [...analyticsKeys.all(orgId), 'screen-detail', screenId, range] as const,
};

/**
 * Overview data for `/analytics`: the recent plays feed plus a per-screen
 * uptime roll-up (capped at the first {@link OVERVIEW_UPTIME_CAP} screens so
 * huge orgs don't fan out an unbounded request storm). One screen's uptime
 * failing is non-fatal — that row reports `uptimePercent: null`.
 */
export function useAnalyticsOverview(): UseQueryResult<AnalyticsOverview, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<AnalyticsOverview, Error>({
    queryKey: analyticsKeys.overview(orgId),
    queryFn: async (): Promise<AnalyticsOverview> => {
      const [page, screenList] = await Promise.all([
        getProofOfPlay({ pageSize: OVERVIEW_RECENT_PAGE_SIZE }),
        listScreens(),
      ]);

      // Every screen is surfaced (needed for correct "needs attention"
      // grouping at 100+ screens — `status` is free on every row), but the
      // 24h uptime *number* is only fetched for the first
      // `OVERVIEW_UPTIME_CAP` so a huge org still can't fan out an
      // unbounded request storm. Screens past the cap report
      // `uptimePercent: null`, same as a failed fetch.
      const uptimeEligible = new Set(
        screenList.slice(0, OVERVIEW_UPTIME_CAP).map((s) => s.id),
      );
      const screens = await Promise.all(
        screenList.map(async (screen): Promise<ScreenWithUptime> => {
          if (!uptimeEligible.has(screen.id)) {
            return { screen, uptimePercent: null };
          }
          try {
            const summary = await getScreenUptime(screen.id, '24h');
            return { screen, uptimePercent: summary.uptimePercentLast24h };
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            console.warn('uptime fetch failed for ' + screen.id + ': ' + message);
            return { screen, uptimePercent: null };
          }
        }),
      );

      return { recent: page.items, screens };
    },
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/**
 * Screen + design options for the proof-of-play filter dropdowns. Soft —
 * a failure here only loses the dropdowns, never the page, so the original
 * page swallowed the error. We surface it via the standard query state but
 * callers can simply read `data` and ignore `isError`.
 */
export function useProofOfPlayFilterOptions(): UseQueryResult<
  ProofOfPlayFilterOptions,
  Error
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<ProofOfPlayFilterOptions, Error>({
    queryKey: analyticsKeys.filterOptions(orgId),
    queryFn: async (): Promise<ProofOfPlayFilterOptions> => {
      const [screens, designPage] = await Promise.all([
        listScreens(),
        listDesigns({ pageSize: FILTER_DESIGNS_PAGE_SIZE }),
      ]);
      return { screens, designs: designPage.data };
    },
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/**
 * Cursor-paginated proof-of-play feed for `/analytics/proof-of-play`.
 * `fetchNextPage()` follows `nextCursor`; flatten `data.pages` for the
 * combined event list. Changing any filter produces a fresh query key, so
 * the feed resets to page one automatically.
 */
export function useProofOfPlay(
  filters: ProofOfPlayFilters,
): UseInfiniteQueryResult<InfiniteData<ProofOfPlayPage, string | null>, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useInfiniteQuery<
    ProofOfPlayPage,
    Error,
    InfiniteData<ProofOfPlayPage, string | null>,
    ReturnType<typeof analyticsKeys.proofOfPlay>,
    string | null
  >({
    queryKey: analyticsKeys.proofOfPlay(orgId, filters),
    queryFn: ({ pageParam }): Promise<ProofOfPlayPage> => {
      const query: ProofOfPlayQuery = {
        cursor: pageParam ?? undefined,
        pageSize: PROOF_OF_PLAY_PAGE_SIZE,
      };
      if (filters.from) query.from = new Date(filters.from).toISOString();
      if (filters.to) query.to = new Date(filters.to).toISOString();
      if (filters.screenId) query.screenId = filters.screenId;
      if (filters.designId) query.designId = filters.designId;
      return getProofOfPlay(query);
    },
    initialPageParam: null,
    getNextPageParam: (lastPage): string | null => lastPage.nextCursor,
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/**
 * Combined per-screen analytics detail for `/analytics/screens/[id]`:
 * the screen row, its 7-day uptime summary, and a page of plays scoped to
 * the screen and optional date range. Disabled until `screenId` is non-empty.
 */
export function useScreenAnalyticsDetail(
  screenId: string,
  range: ScreenAnalyticsRange,
): UseQueryResult<ScreenAnalyticsDetail, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<ScreenAnalyticsDetail, Error>({
    queryKey: analyticsKeys.screenDetail(orgId, screenId, range),
    queryFn: async (): Promise<ScreenAnalyticsDetail> => {
      const [screen, uptime, page] = await Promise.all([
        getScreen(screenId),
        getScreenUptime(screenId, '7d'),
        getProofOfPlay({
          screenId,
          from: range.from ? new Date(range.from).toISOString() : undefined,
          to: range.to ? new Date(range.to).toISOString() : undefined,
          pageSize: SCREEN_DETAIL_PAGE_SIZE,
        }),
      ]);
      return { screen, uptime, events: page.items };
    },
    enabled: !!orgId && screenId.length > 0,
    staleTime: 30_000,
  });
}
