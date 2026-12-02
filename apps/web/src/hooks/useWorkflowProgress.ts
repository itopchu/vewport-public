'use client';

/**
 * useWorkflowProgress — derives the 5-step build-flow stepper state for
 * the route the user is currently on.
 *
 * On mount (and after `refreshCounts()`), fires the 5 list probes in
 * parallel with `pageSize: 1`, mirroring the pattern used by the
 * dashboard `<NextSteps />` card. Results are cached in
 * `useWorkflowProgressStore` so cross-page navigation doesn't refetch
 * within the TTL.
 *
 * Counts caveat: the cursor-paginated endpoints (media/designs/playlists/
 * schedules) do not return totals — `pageSize: 1` only tells us "any vs
 * none". `listScreens()` returns the full list, so its length IS the
 * real count. The hook reflects this honestly: `count` is the actual
 * number for screens, and 0/1 for the others. UI should treat the
 * `isComplete` boolean as the source of truth.
 */

import { useCallback, useEffect, useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { ApiError } from '@/lib/api-client';
import { listMedia } from '@/lib/media-api';
import { listDesigns } from '@/lib/designs-api';
import { listCompositions } from '@/lib/compositions-api';
import { listPlaylists } from '@/lib/playlists-api';
import { getScreenStats } from '@/lib/screens-api';
import { listSchedules } from '@/lib/schedules-api';
import {
  useWorkflowProgressStore,
  type WorkflowCounts,
} from '@/stores/workflowProgressStore';

export type WorkflowStageId =
  | 'media'
  | 'designs'
  | 'compositions'
  | 'playlists'
  | 'screens'
  | 'schedules';

export interface WorkflowStage {
  id: WorkflowStageId;
  /** Short label rendered in the stepper. Title-cased. */
  label: string;
  /** Sidebar IA group, kept here so we can show it on hover/aria. */
  pillar: 'Create' | 'Publish';
  href: string;
  /** Real count for screens; 0 or 1 (any-marker) for the others. Null = loading. */
  count: number | null;
  /** Source of truth for the ✓ / ○ visual: count > 0. */
  isComplete: boolean;
  /** True when the active route matches this stage. */
  isCurrent: boolean;
}

export interface UseWorkflowProgressResult {
  stages: WorkflowStage[];
  currentStageId: WorkflowStageId | null;
  /** Index of currentStageId in the stages array, or -1 if none. */
  currentIndex: number;
  /** True until the first probe round finishes. */
  isLoading: boolean;
  /** Re-fire the 5 probes. Pages can call after a mutation to refresh dots. */
  refreshCounts: () => void;
}

const STAGE_ORDER: ReadonlyArray<{ id: WorkflowStageId; label: string; pillar: WorkflowStage['pillar']; href: string; pathPrefixes: string[] }> = [
  { id: 'media',      label: 'Media',     pillar: 'Create', href: '/media',     pathPrefixes: ['/media'] },
  // Templates is a "shortcut" inside Designs — a user on /templates is
  // still in the Designs stage of the build flow.
  { id: 'designs',    label: 'Designs',   pillar: 'Create', href: '/designs',   pathPrefixes: ['/designs', '/templates'] },
  // Compositions — the "page" layer that places designs/media onto one
  // canvas, between Designs and Playlists in the content hierarchy.
  { id: 'compositions', label: 'Compositions', pillar: 'Create', href: '/compositions', pathPrefixes: ['/compositions'] },
  { id: 'playlists',  label: 'Playlists', pillar: 'Create', href: '/playlists', pathPrefixes: ['/playlists'] },
  // Groups is "advanced" inside Screens — same stage.
  { id: 'screens',    label: 'Screens',   pillar: 'Publish', href: '/screens',   pathPrefixes: ['/screens'] },
  { id: 'schedules',  label: 'Schedules', pillar: 'Publish', href: '/schedules', pathPrefixes: ['/schedules'] },
];

export const WORKFLOW_STAGE_PATH_PREFIXES: ReadonlyArray<string> = STAGE_ORDER.flatMap(
  (s) => s.pathPrefixes,
);

function pickCurrent(pathname: string | null): WorkflowStageId | null {
  if (!pathname) return null;
  for (const stage of STAGE_ORDER) {
    for (const prefix of stage.pathPrefixes) {
      if (pathname === prefix || pathname.startsWith(prefix + '/')) return stage.id;
    }
  }
  return null;
}

const COUNT_CACHE_TTL_MS = 60_000;

function shouldRefetch(lastFetchedAt: number | null): boolean {
  if (lastFetchedAt === null) return true;
  return Date.now() - lastFetchedAt > COUNT_CACHE_TTL_MS;
}

export function useWorkflowProgress(): UseWorkflowProgressResult {
  const pathname = usePathname();
  const counts = useWorkflowProgressStore((s) => s.counts);
  const lastFetchedAt = useWorkflowProgressStore((s) => s.lastFetchedAt);
  const generation = useWorkflowProgressStore((s) => s.generation);
  const setCounts = useWorkflowProgressStore((s) => s.setCounts);
  const bumpGeneration = useWorkflowProgressStore((s) => s.bumpGeneration);

  useEffect(() => {
    if (!shouldRefetch(lastFetchedAt)) return;

    let cancelled = false;

    const swallow = (label: string) => (err: unknown): null => {
      if (err instanceof ApiError || err instanceof Error) {
        // Same fail-soft pattern as the dashboard NextSteps probes —
        // a flaky list endpoint should not crash the global stepper.
        console.warn('Workflow stepper: failed to load ' + label + ' count:', err.message);
      }
      return null;
    };

    const load = async (): Promise<void> => {
      const [media, designs, compositions, playlists, screens, schedules] =
        await Promise.all([
          listMedia({ pageSize: 1 }).catch(swallow('media')),
          listDesigns({ pageSize: 1 }).catch(swallow('designs')),
          listCompositions({ pageSize: 1 }).catch(swallow('compositions')),
          listPlaylists({ pageSize: 1 }).catch(swallow('playlists')),
          getScreenStats().catch(swallow('screens')),
          listSchedules({ pageSize: 1 }).catch(swallow('schedules')),
        ]);
      if (cancelled) return;
      const next: WorkflowCounts = {
        media: media ? media.data.length : null,
        designs: designs ? designs.data.length : null,
        compositions: compositions ? compositions.data.length : null,
        playlists: playlists ? playlists.data.length : null,
        // Paired (not merely created) displays via the grouped stats endpoint —
        // no rows transferred. Pairing a device is the real activation
        // milestone, so an unpaired draft must NOT mark the step complete.
        screens: screens ? screens.paired : null,
        schedules: schedules ? schedules.data.length : null,
      };
      setCounts(next);
    };

    void load();
    return () => {
      cancelled = true;
    };
    // `generation` is in the dep list so refreshCounts() (which bumps it)
    // re-runs the probes even if the TTL has not elapsed.
  }, [lastFetchedAt, generation, setCounts]);

  const currentStageId = useMemo(() => pickCurrent(pathname ?? null), [pathname]);

  const stages = useMemo<WorkflowStage[]>(() => {
    return STAGE_ORDER.map((s) => {
      const c = counts[s.id];
      return {
        id: s.id,
        label: s.label,
        pillar: s.pillar,
        href: s.href,
        count: c,
        isComplete: c !== null && c > 0,
        isCurrent: currentStageId === s.id,
      };
    });
  }, [counts, currentStageId]);

  const currentIndex = useMemo(
    () => (currentStageId ? stages.findIndex((s) => s.id === currentStageId) : -1),
    [stages, currentStageId],
  );

  const isLoading = useMemo(
    () => stages.every((s) => s.count === null) && lastFetchedAt === null,
    [stages, lastFetchedAt],
  );

  const refreshCounts = useCallback((): void => {
    // Bumping the generation reruns the probe effect immediately,
    // bypassing the TTL gate. Caller doesn't need to await — the
    // store will publish new counts when the probes resolve.
    useWorkflowProgressStore.setState({ lastFetchedAt: null });
    bumpGeneration();
  }, [bumpGeneration]);

  return { stages, currentStageId, currentIndex, isLoading, refreshCounts };
}
