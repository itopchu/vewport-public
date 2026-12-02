'use client';

/**
 * P1 #1 — TanStack-Query data layer for the **dashboard** (Home) cluster.
 *
 * The Home page (`/dashboard`) is a read-only roll-up that fans several
 * independent fetches into one screen:
 *   - the org's screens (drives the "Screens" + "Online now" stat cards
 *     and the "Needs attention" errored-screen list),
 *   - storage usage (the "Storage" stat card + storage attention rows),
 *   - the analytics dashboard roll-up (the "Plays today" stat card),
 *   - onboarding counts (designs / compositions / playlists / screens /
 *     schedules) for the "Next steps" checklist.
 *
 * Ownership / store discipline
 * ----------------------------
 * Screens and storage are NOT owned by this cluster — they belong to the
 * screens and media clusters, which already seed their respective Zustand
 * stores (`screensStore`, `mediaStore`) from inside their own query
 * `queryFn`s. The dashboard must NOT write those shared stores (that would
 * race the owning clusters). Instead we COMPOSE the owning clusters' hooks
 * here so the shared stores get seeded by their rightful owner, and the page
 * continues to read the live store selectors (`useOnlineCount`,
 * `useStorageUsage`) that also receive real-time socket patches.
 *
 * `getDashboardStats` is the one fetch this cluster genuinely owns — the
 * analytics cluster deliberately left it to us (see the note atop
 * `useAnalytics.ts`). We return it straight from the query rather than
 * mirroring it into `analyticsStore`, so the dashboard touches no shared
 * store.
 *
 * Every query key embeds the active org id so an org switch — which calls
 * `queryClient.clear()` + `resetDomainStores()` in the dashboard layout —
 * drops the prior org's cache and the keyed subtree refetches against the
 * new tenant. Reads are gated on a non-null org id via `enabled`.
 *
 * These are all read-only report surfaces — there are no mutations and no
 * DB schema changes, so no migration accompanies this file.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { ScreenStatus, type DashboardStats, type Screen } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { getDashboardStats } from '@/lib/analytics-api';
import { listDesigns } from '@/lib/designs-api';
import { listCompositions } from '@/lib/compositions-api';
import { listPlaylists } from '@/lib/playlists-api';
import { listSchedules } from '@/lib/schedules-api';
import { getScreenStats, listScreensPage } from '@/lib/screens-api';
import { ApiError } from '@/lib/api-client';
import { useStorageUsage as useMediaStorageUsageQuery } from '@/hooks/useMedia';

// ---------------------------------------------------------------------------
// Query-key factory
//
// `all(orgId)` is the cluster root; the analytics roll-up and onboarding
// counts derive from it. The active org id is the first segment so an org
// switch yields a disjoint key space and the layout's `queryClient.clear()`
// is a sufficient flush.
// ---------------------------------------------------------------------------

export const dashboardKeys = {
  all: (orgId: string | null) => ['dashboard', orgId] as const,
  stats: (orgId: string | null) =>
    [...dashboardKeys.all(orgId), 'stats'] as const,
  onboarding: (orgId: string | null) =>
    [...dashboardKeys.all(orgId), 'onboarding'] as const,
};

/**
 * Per-resource counts backing the "Next steps" onboarding checklist. A
 * `null` field means that resource's count probe failed (a soft error — one
 * bad probe must never blank the whole checklist), so the step renders as
 * "not yet" rather than disappearing.
 */
export interface OnboardingCounts {
  designs: number | null;
  compositions: number | null;
  playlists: number | null;
  screens: number | null;
  schedules: number | null;
}

/**
 * Logs a soft failure for one onboarding count probe and yields `null` so
 * the surrounding `Promise.all` resolves with a partial result instead of
 * rejecting. Mirrors the per-call `.catch(swallow(...))` the page used
 * before this migration so behavior is unchanged.
 */
function swallowCount(label: string): (err: unknown) => null {
  return (err: unknown): null => {
    if (err instanceof ApiError || err instanceof Error) {
      console.warn(
        'Failed to load ' + label + ' count for onboarding: ' + err.message,
      );
    }
    return null;
  };
}

/**
 * Composes the live screens + storage signals the dashboard renders.
 *
 * This does NOT return data — it returns the two owning clusters' query
 * states purely so the dashboard can drive a unified loading / error /
 * background-refresh affordance off them. The actual values are read by the
 * page from the seeded store selectors (`useOnlineCount`, `useStorageUsage`),
 * which the owning clusters keep fresh (including via live socket patches).
 *
 * Calling the owning clusters' hooks here means THEY perform the store
 * seeding inside their own `queryFn`s; the dashboard never writes the shared
 * stores itself.
 */
export interface DashboardSignals {
  storageQuery: UseQueryResult<unknown, Error>;
  statsQuery: UseQueryResult<DashboardStats, Error>;
}

/**
 * The analytics dashboard roll-up (30 s server-cached) — the one fetch this
 * cluster owns outright. Returned straight from the query; the page reads
 * `data.playsToday` for the "Plays today" stat card. No store write.
 */
export function useDashboardStats(): UseQueryResult<DashboardStats, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<DashboardStats, Error>({
    queryKey: dashboardKeys.stats(orgId),
    queryFn: getDashboardStats,
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/**
 * Onboarding counts for the "Next steps" checklist. One fan-out request per
 * resource (each probed with `pageSize: 1`, screens via the full list whose
 * length is the count), every probe individually soft-failing to `null`.
 *
 * Owned by this cluster: it probes *counts only* (not full lists that would
 * collide with the designs / compositions / playlists / schedules clusters'
 * own list caches and stores), and writes nothing back to any store.
 */
export function useDashboardOnboardingCounts(): UseQueryResult<
  OnboardingCounts,
  Error
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<OnboardingCounts, Error>({
    queryKey: dashboardKeys.onboarding(orgId),
    queryFn: async (): Promise<OnboardingCounts> => {
      const [designs, compositions, playlists, screens, schedules] =
        await Promise.all([
          listDesigns({ pageSize: 1 }).catch(swallowCount('designs')),
          listCompositions({ pageSize: 1 }).catch(swallowCount('compositions')),
          listPlaylists({ pageSize: 1 }).catch(swallowCount('playlists')),
          getScreenStats().catch(swallowCount('screens')),
          listSchedules({ pageSize: 1 }).catch(swallowCount('schedules')),
        ]);
      return {
        designs: designs ? designs.data.length : null,
        compositions: compositions ? compositions.data.length : null,
        playlists: playlists ? playlists.data.length : null,
        // Paired (not merely created) displays via grouped stats — no rows
        // pulled. Pairing a device is the real activation milestone, so an
        // unpaired draft must NOT mark the "screens" step done.
        screens: screens ? screens.paired : null,
        schedules: schedules ? schedules.data.length : null,
      };
    },
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/**
 * Top-level dashboard data hook. Fires the screens + storage owning-cluster
 * queries (which seed `screensStore` / `mediaStore`) and the analytics
 * roll-up query this cluster owns, then hands their query states back so the
 * page can render loading / error / background-refresh affordances without a
 * hand-rolled `useEffect` + `useState` fetch block.
 *
 * The page reads the actual screen/storage values from the live store
 * selectors and the plays figure from `statsQuery.data` — the dashboard
 * itself writes no shared store.
 */
export function useDashboardOverview(): DashboardSignals {
  const storageQuery = useMediaStorageUsageQuery();
  const statsQuery = useDashboardStats();
  return { storageQuery, statsQuery };
}

/**
 * The errored screens to surface in "Needs attention", capped at
 * {@link limit} rows (the dashboard shows ≤5 and an overflow row computed
 * from the fleet-wide error total). Fetches only the small page — the
 * dashboard no longer loads the whole screens list — so it scales to large
 * fleets. The true error TOTAL for the overflow line comes from
 * `useScreenStatsQuery().data.error` in the page.
 */
export function useErroredScreensQuery(
  limit = 5,
): UseQueryResult<Screen[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<Screen[], Error>({
    queryKey: [...dashboardKeys.all(orgId), 'errored-screens', limit] as const,
    queryFn: async (): Promise<Screen[]> => {
      const page = await listScreensPage({
        status: ScreenStatus.ERROR,
        page: 1,
        pageSize: limit,
      });
      return page.data;
    },
    enabled: !!orgId,
    staleTime: 30_000,
  });
}
