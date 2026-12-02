'use client';

import { useEffect } from 'react';
import { OrgRole } from '@vewport/shared-types';
import { useUIStore } from '@/stores/uiStore';
import { useAuthStore } from '@/stores/authStore';
import { useOnboardingState } from '@/hooks/useOnboarding';

/**
 * Auto-fires the global nav tour once per user, after persist has
 * rehydrated and only if the `nav` tour has not been completed/dismissed.
 * Mounted inside the dashboard layout so it can also depend on the
 * authenticated session being ready.
 *
 * Render-less companion to <TourEngine />: this decides WHEN to launch the
 * nav tour; TourEngine decides WHAT to render. Uses `launchTour` (not
 * restart) so a refresh mid-tour resumes from the persisted step rather
 * than restarting at step 0 (item 22 — resumable + non-forcing).
 *
 * First-run coordination: the welcome questionnaire (<WelcomeLauncher>)
 * must run BEFORE the nav tour for a brand-new org OWNER. While that owner
 * still owes the welcome (onboarding not completed) this launcher holds
 * back — the welcome owns the hand-off and calls `launchTour('nav')` itself
 * on finish/skip. Non-owners (whose owner-only state read errors / is
 * undefined) and already-onboarded owners are not gated, so the tour fires
 * for them as before.
 */
export function OnboardingTourLauncher(): null {
  const hydrated = useUIStore((s) => s.hydrated);
  const completed = useUIStore((s) => s.tourCompletion.nav === true);
  // Persisted "already shown in this browser" flag — set by launchTour on
  // ANY launch (this auto-fire, the welcome handoff, or a manual replay).
  // Gating on it means the auto-fire happens at most once per browser,
  // ever — even when the user abandoned the tour mid-way (navigated off
  // without completing/dismissing, so `completed` never flipped).
  const offered = useUIStore((s) => s.tourOffered.nav === true);
  const activeTourId = useUIStore((s) => s.activeTourId);
  // Session-scoped: true once EITHER launcher has launched nav this load.
  // The welcome handoff (<WelcomeLauncher>) launches nav and sets this, so
  // the auto-fire below short-circuits even during the brief
  // `activeTourId === null` window after the welcome closes but before the
  // tour overlay mounts — closing the "toured twice" double-walk.
  const navLaunched = useUIStore((s) => s.launchedTours.nav === true);
  // The welcome handoff launches the GUIDED BUILD instead of nav when the
  // owner chose to build their own (own_guided/both). In that case the nav
  // auto-fire must NOT stack on top of the running guided build, so bail if
  // guided-build has been launched this session too (same brief
  // `activeTourId === null` window as nav).
  const guidedBuildLaunched = useUIStore(
    (s) => s.launchedTours['guided-build'] === true,
  );
  const launchTour = useUIStore((s) => s.launchTour);

  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const organizations = useAuthStore((s) => s.organizations);
  const isOwner =
    organizations.find((o) => o.id === activeOrgId)?.role === OrgRole.OWNER;
  const { data: onboardingState } = useOnboardingState();
  // Only an OWNER with a resolved, NOT-yet-completed onboarding state is
  // owed the welcome; suppress the tour for exactly that case so the
  // welcome runs first and hands off cleanly.
  const welcomePending =
    isOwner && onboardingState !== undefined && !onboardingState.completed;

  useEffect(() => {
    if (!hydrated) return;
    if (completed) return;
    // Ever offered in this browser (persisted) — never auto-fire again,
    // even for an abandoned tour. Manual replays don't route through here.
    if (offered) return;
    if (welcomePending) return;
    if (activeTourId !== null) return;
    // Already launched this session (by us earlier, or by the welcome
    // handoff — nav OR the guided build) — never re-fire, so the user is
    // never toured twice.
    if (navLaunched || guidedBuildLaunched) return;
    // Small delay so the dashboard chrome (sidebar, topbar, workflow
    // stepper) has time to mount and lay out — the tour anchors on
    // sidebar elements and we don't want it firing before they exist.
    const t = window.setTimeout(() => launchTour('nav'), 600);
    return () => window.clearTimeout(t);
  }, [
    hydrated,
    completed,
    offered,
    welcomePending,
    activeTourId,
    navLaunched,
    guidedBuildLaunched,
    launchTour,
  ]);

  return null;
}
