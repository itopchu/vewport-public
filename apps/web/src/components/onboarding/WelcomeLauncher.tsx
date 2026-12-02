'use client';

/**
 * WelcomeLauncher — decides WHEN the first-run welcome questionnaire opens,
 * and owns the hand-off to the nav tour.
 *
 * Render-less companion to <WelcomeDialog>, mounted in the dashboard layout
 * next to <OnboardingTourLauncher>. After the auth + onboarding-state reads
 * have resolved it opens the dialog exactly once, and ONLY when:
 *   - the persisted UI store has hydrated (so we don't fight the tour's own
 *     hydration gate), and
 *   - onboarding is NOT yet completed (`state.completed === false`), and
 *   - the current user is the OWNER of the active org (the endpoints are
 *     owner-only; a non-owner could never complete it).
 *
 * Coordination with the nav tour: the welcome runs FIRST. While it is open
 * (or still pending an owner's first answer) the <OnboardingTourLauncher>
 * suppresses its auto-launch by reading the SAME onboarding state — it waits
 * until onboarding is completed for owners. When the owner finishes or skips,
 * THIS component launches the nav tour, so the two never overlap. A
 * non-owner (or an already-onboarded owner) never opens the welcome, and the
 * tour launcher proceeds normally for them.
 *
 * `openedRef` guarantees the dialog opens at most once per mount even if the
 * query refetches — it never re-pops after the owner has engaged with it.
 */

import { useEffect, useRef, useState } from 'react';
import { OrgRole, type OnboardingContentSource } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';
import { useOnboardingState } from '@/hooks/useOnboarding';
import { WelcomeDialog } from './WelcomeDialog';

/**
 * True when the active user owns the active org. Reads `role` off the
 * matched membership in the persisted auth store; defaults to false until
 * the membership resolves so the welcome never flashes for a non-owner.
 */
function useIsActiveOrgOwner(): boolean {
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const organizations = useAuthStore((s) => s.organizations);
  const active = organizations.find((o) => o.id === activeOrgId);
  return active?.role === OrgRole.OWNER;
}

export function WelcomeLauncher(): JSX.Element | null {
  const authHydrated = useAuthStore((s) => s.hydrated);
  const uiHydrated = useUIStore((s) => s.hydrated);
  const launchTour = useUIStore((s) => s.launchTour);
  const isOwner = useIsActiveOrgOwner();

  const { data: state } = useOnboardingState();

  const [open, setOpen] = useState(false);
  const openedRef = useRef(false);

  useEffect(() => {
    if (openedRef.current) return;
    if (!authHydrated || !uiHydrated) return;
    if (!isOwner) return;
    if (!state) return;
    if (state.completed) return;
    openedRef.current = true;
    setOpen(true);
  }, [authHydrated, uiHydrated, isOwner, state]);

  // Resolve (finish or skip): close the dialog and hand off to the tour the
  // owner's content-source choice implies, so the welcome and the tour run in
  // sequence, never at once.
  //   - 'samples' / 'skip' → the nav GRAND TOUR (browse where things live).
  //   - 'own_guided' / 'both' → the guided BUILD walkthrough (create the first
  //     real content step by step). 'both' has the samples seeded to reference
  //     while building.
  //   - 'none' → NO tour: the owner explicitly chose "neither" on the final
  //     step, so pushing a tour anyway would override that answer. Tours stay
  //     available from the help menu.
  const handleDone = (source: OnboardingContentSource | 'skip'): void => {
    setOpen(false);
    if (source === 'own_guided' || source === 'both') {
      launchTour('guided-build');
    } else if (source !== 'none') {
      launchTour('nav');
    }
  };

  if (!open) return null;
  return <WelcomeDialog open={open} onDone={handleDone} />;
}
