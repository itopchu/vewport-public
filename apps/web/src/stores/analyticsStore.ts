'use client';

import { create } from 'zustand';
import type { DashboardStats, ScreenUptimeSummary } from '@vewport/shared-types';

/**
 * Analytics store.
 *
 * Most of the analytics surface is server-state with short TTLs, so this
 * store is deliberately slim — it caches the dashboard roll-up (freshly
 * fetched on mount) and per-screen uptime summaries so navigation doesn't
 * re-fetch while the user bounces between `/analytics` tabs.
 */
interface AnalyticsState {
  dashboard: DashboardStats | null;
  dashboardFetchedAt: number | null;
  uptimeByScreenId: Record<string, ScreenUptimeSummary>;
  setDashboard: (stats: DashboardStats) => void;
  setUptime: (summary: ScreenUptimeSummary) => void;
  reset: () => void;
}

const INITIAL_STATE: Pick<
  AnalyticsState,
  'dashboard' | 'dashboardFetchedAt' | 'uptimeByScreenId'
> = {
  dashboard: null,
  dashboardFetchedAt: null,
  uptimeByScreenId: {},
};

export const useAnalyticsStore = create<AnalyticsState>()((set) => ({
  ...INITIAL_STATE,
  setDashboard: (stats) =>
    set({ dashboard: stats, dashboardFetchedAt: Date.now() }),
  setUptime: (summary) =>
    set((state) => ({
      uptimeByScreenId: {
        ...state.uptimeByScreenId,
        [summary.screenId]: summary,
      },
    })),
  reset: () => set(INITIAL_STATE),
}));

export function useDashboardStats(): DashboardStats | null {
  return useAnalyticsStore((s) => s.dashboard);
}

export function useScreenUptime(screenId: string | null | undefined): ScreenUptimeSummary | null {
  return useAnalyticsStore((s) =>
    screenId ? (s.uptimeByScreenId[screenId] ?? null) : null,
  );
}
