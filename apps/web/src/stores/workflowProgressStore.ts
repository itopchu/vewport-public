'use client';

/**
 * Workflow-progress store — caches the 5 onboarding "any-entity" booleans
 * for the WorkflowStepper that sits between the topbar and main content
 * on every BUILD/COMPOSE/OPERATE page.
 *
 * Why a store (not just useState in the hook):
 *   - The stepper mounts on every routed page in the dashboard shell.
 *     Without a cache, we would refire 5 list probes on every navigation.
 *   - A 60s TTL is plenty: counts only change when the user mutates
 *     entities, and `refreshCounts()` lets pages opt-in to invalidate
 *     after their own create/delete actions (wiring deferred — see hook).
 *
 * Why non-persisted: the booleans must reflect the live org. Persisting
 * across sessions would leak across org switches.
 */

import { create } from 'zustand';

export interface WorkflowCounts {
  /** > 0 when the org has at least one media asset. Null = not loaded. */
  media: number | null;
  designs: number | null;
  compositions: number | null;
  playlists: number | null;
  screens: number | null;
  schedules: number | null;
}

interface WorkflowProgressState {
  counts: WorkflowCounts;
  /** ms epoch of the last successful fetch, or null if never fetched. */
  lastFetchedAt: number | null;
  /** Generation counter — incremented when refreshCounts() is called or org changes. */
  generation: number;
  setCounts: (counts: WorkflowCounts) => void;
  reset: () => void;
  bumpGeneration: () => void;
}

const EMPTY_COUNTS: WorkflowCounts = {
  media: null,
  designs: null,
  compositions: null,
  playlists: null,
  screens: null,
  schedules: null,
};

export const useWorkflowProgressStore = create<WorkflowProgressState>()((set, get) => ({
  counts: EMPTY_COUNTS,
  lastFetchedAt: null,
  generation: 0,
  setCounts: (counts) => set({ counts, lastFetchedAt: Date.now() }),
  reset: () => set({ counts: EMPTY_COUNTS, lastFetchedAt: null, generation: get().generation + 1 }),
  bumpGeneration: () => set({ generation: get().generation + 1 }),
}));
