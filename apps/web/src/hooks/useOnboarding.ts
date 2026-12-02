'use client';

/**
 * TanStack Query hooks for the first-run onboarding cluster.
 *
 * The state read is a plain keyed `useQuery` (`['onboarding','state']`,
 * org-scoped like every other cluster so an org switch yields a disjoint
 * key space and the dashboard layout's `queryClient.clear()` flushes it).
 *
 * The three mutations (complete / skip / clear-samples) all touch content
 * the rest of the app caches: completing can SEED designs / compositions /
 * playlists / screens, and clearing REMOVES them. So on success each
 * mutation invalidates not just `['onboarding','state']` but the designs,
 * playlists, screens, and dashboard-overview cluster roots too, so the
 * seeded (or removed) content and the onboarding-counts checklist repaint
 * immediately without a manual refetch.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import type {
  ClearSamplesResult,
  ClearWorkspaceResult,
  CompleteOnboardingResult,
  FeatureUsage,
  OnboardingState,
  WidgetShowcaseResult,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { track } from '@/lib/analytics';
import { designsKeys } from '@/hooks/useDesigns';
import { compositionsKeys } from '@/hooks/useCompositions';
import { playlistsKeys } from '@/hooks/usePlaylists';
import { screensKeys } from '@/hooks/useScreens';
import { dashboardKeys } from '@/hooks/useDashboardOverview';
import {
  clearSamples,
  clearWorkspace,
  completeOnboarding,
  getFeatureUsage,
  getOnboardingState,
  seedWidgetShowcase,
  skipOnboarding,
  type ClearWorkspacePayload,
  type CompleteOnboardingPayload,
} from '@/lib/onboarding-api';

/**
 * Query-key factory. `all` is the cluster root; `state` is the single
 * read. The active org id is folded in so switching orgs yields disjoint
 * caches and the layout's `queryClient.clear()` is a sufficient flush.
 */
// Internal query-key factory — used only within this module's own hooks;
// not exported (mirrors teamKeys' documented rationale in useTeam.ts).
const onboardingKeys = {
  all: (orgId: string | null) => ['onboarding', orgId] as const,
  state: (orgId: string | null) =>
    [...onboardingKeys.all(orgId), 'state'] as const,
  featureUsage: (orgId: string | null) =>
    [...onboardingKeys.all(orgId), 'feature-usage'] as const,
};

/**
 * Current onboarding state for the active org. Gated on a non-null org id
 * (the read is org-scoped and OWNER-only server-side) so it never fires
 * before auth has resolved an active org.
 */
export function useOnboardingState(): UseQueryResult<OnboardingState, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<OnboardingState, Error>({
    queryKey: onboardingKeys.state(orgId),
    queryFn: () => getOnboardingState(),
    enabled: !!orgId,
    staleTime: 60_000,
  });
}

/**
 * Which optional features the active org has actually used.
 *
 * Contextual tips subscribe to this so a tip only appears while the tool it
 * teaches is still unused — a tip that keeps advertising a feature the
 * operator already uses daily is noise, and noise teaches people to ignore
 * the tip surface entirely.
 *
 * Cheap server-side existence probes, so this is safe to mount anywhere a tip
 * renders; the long `staleTime` keeps it to roughly one request per session
 * (usage does not change moment to moment, and a tip disappearing a few
 * minutes late is harmless).
 */
export function useFeatureUsage(): UseQueryResult<FeatureUsage, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<FeatureUsage, Error>({
    queryKey: onboardingKeys.featureUsage(orgId),
    queryFn: () => getFeatureUsage(),
    enabled: !!orgId,
    staleTime: 5 * 60_000,
  });
}

/**
 * Invalidate every cache a seed/clear touches: the onboarding state, the
 * content clusters that can gain or lose seeded rows, and the dashboard
 * overview whose onboarding counts drive the "Next steps" checklist.
 */
function invalidateContentCaches(
  qc: ReturnType<typeof useQueryClient>,
  orgId: string | null,
): void {
  void qc.invalidateQueries({ queryKey: onboardingKeys.all(orgId) });
  void qc.invalidateQueries({ queryKey: designsKeys.all(orgId) });
  void qc.invalidateQueries({ queryKey: compositionsKeys.all(orgId) });
  void qc.invalidateQueries({ queryKey: playlistsKeys.all(orgId) });
  void qc.invalidateQueries({ queryKey: screensKeys.all(orgId) });
  void qc.invalidateQueries({ queryKey: dashboardKeys.all(orgId) });
}

/**
 * Persist the questionnaire answers and (optionally) seed the sample
 * workspace. On success the freshly-returned state is written straight
 * into the state cache so the launcher / banner reflect it without a
 * round-trip, then the content clusters are invalidated so the seeded
 * designs / playlists / screens appear immediately.
 */
export function useCompleteOnboarding(): UseMutationResult<
  CompleteOnboardingResult,
  Error,
  CompleteOnboardingPayload
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (payload: CompleteOnboardingPayload) =>
      completeOnboarding(payload),
    onSuccess: (result) => {
      qc.setQueryData(onboardingKeys.state(orgId), result.state);
      invalidateContentCaches(qc, orgId);
      track('onboarding_completed', { seededSamples: result.seeded !== null });
    },
  });
}

/** Mark onboarding completed without answering / seeding ("Skip for now"). */
export function useSkipOnboarding(): UseMutationResult<
  OnboardingState,
  Error,
  void
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: () => skipOnboarding(),
    onSuccess: (state) => {
      qc.setQueryData(onboardingKeys.state(orgId), state);
      // Skipping seeds nothing, but still refresh the state so the launcher
      // never re-opens; no content cluster changed.
      void qc.invalidateQueries({ queryKey: onboardingKeys.all(orgId) });
    },
  });
}

/**
 * Remove every `isSample` record across the org. On success the returned
 * state (with `sampleContentCount: 0`) is written into the cache so the
 * banner disappears at once, then the content clusters are invalidated so
 * the removed rows drop from every list.
 */
export function useClearSamples(): UseMutationResult<
  ClearSamplesResult,
  Error,
  void
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: () => clearSamples(),
    onSuccess: (result) => {
      qc.setQueryData(onboardingKeys.state(orgId), result.state);
      invalidateContentCaches(qc, orgId);
    },
  });
}

/**
 * Seed (or idempotently re-create) the universal all-widgets sample showcase.
 * On success the freshly-returned state is written into the cache so the sample
 * banner reflects the new count, then the content clusters (designs /
 * compositions / playlists) are invalidated so the seeded showcase appears
 * immediately without a manual refetch.
 */
export function useSeedWidgetShowcase(): UseMutationResult<
  WidgetShowcaseResult,
  Error,
  void
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: () => seedWidgetShowcase(),
    onSuccess: (result) => {
      qc.setQueryData(onboardingKeys.state(orgId), result.state);
      invalidateContentCaches(qc, orgId);
    },
  });
}

/**
 * Irreversibly delete ALL workspace content and re-arm onboarding (the
 * OWNER-only "Clear workspace" reset). On success the returned state — with
 * `completed: false` and `sampleContentCount: 0` — is written into the cache so
 * the welcome dialog re-fires immediately, then every content cluster is
 * invalidated so the emptied lists repaint without a manual refetch.
 */
export function useClearWorkspace(): UseMutationResult<
  ClearWorkspaceResult,
  Error,
  ClearWorkspacePayload
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (payload: ClearWorkspacePayload) => clearWorkspace(payload),
    onSuccess: (result) => {
      qc.setQueryData(onboardingKeys.state(orgId), result.state);
      invalidateContentCaches(qc, orgId);
    },
  });
}
