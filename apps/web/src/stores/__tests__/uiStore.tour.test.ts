import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useUIStore } from '@/stores/uiStore';

/**
 * Focused tests for the generic, behaviour-driven tour engine slice of the
 * uiStore (item 22): launch/resume, advance clamping, dismissal persistence,
 * and the backward-compatible single-tour shims.
 */

function resetStore(): void {
  useUIStore.setState({
    activeTourId: null,
    tourStepIndex: 0,
    tourCompletion: {},
    tourResume: {},
    tourOffered: {},
    launchedTours: {},
    tourActive: false,
    tourCompleted: false,
  });
}

beforeEach(resetStore);
afterEach(resetStore);

describe('uiStore tour engine', () => {
  it('launchTour opens a tour at step 0 and sets activeTourId', () => {
    useUIStore.getState().launchTour('nav');
    const s = useUIStore.getState();
    expect(s.activeTourId).toBe('nav');
    expect(s.tourStepIndex).toBe(0);
    // Legacy shim mirrors the nav tour.
    expect(s.tourActive).toBe(true);
  });

  it('advanceTour steps forward and is clamped to the last step', () => {
    useUIStore.getState().launchTour('designer');
    useUIStore.getState().advanceTour(3); // 3-step tour
    expect(useUIStore.getState().tourStepIndex).toBe(1);
    useUIStore.getState().advanceTour(3);
    expect(useUIStore.getState().tourStepIndex).toBe(2);
    // Already on the last step — stays put.
    useUIStore.getState().advanceTour(3);
    expect(useUIStore.getState().tourStepIndex).toBe(2);
  });

  it('persists the resume step as the user advances', () => {
    useUIStore.getState().launchTour('nav');
    useUIStore.getState().advanceTour(7);
    useUIStore.getState().advanceTour(7);
    expect(useUIStore.getState().tourResume.nav).toBe(2);
  });

  it('resumes from the persisted step on a non-restart launch', () => {
    // Simulate a prior session that got to step 3.
    useUIStore.setState({ tourResume: { nav: 3 } });
    useUIStore.getState().launchTour('nav');
    expect(useUIStore.getState().tourStepIndex).toBe(3);
  });

  it('restart launch resets to step 0, clears the resume point, and PRESERVES completion', () => {
    useUIStore.setState({ tourResume: { nav: 3 }, tourCompletion: { nav: true } });
    useUIStore.getState().launchTour('nav', { restart: true });
    const s = useUIStore.getState();
    expect(s.tourStepIndex).toBe(0);
    expect(s.tourResume.nav).toBeUndefined();
    // Completion must survive a manual replay: if the replay is abandoned
    // mid-way, a cleared flag would re-arm the first-run auto-offer and
    // re-enter the nag loop on every subsequent page load.
    expect(s.tourCompletion.nav).toBe(true);
    expect(s.tourCompleted).toBe(true);
  });

  it('dismissTour marks the tour completed, closes it, and clears its resume', () => {
    useUIStore.getState().launchTour('nav');
    useUIStore.getState().advanceTour(7);
    useUIStore.getState().dismissTour();
    const s = useUIStore.getState();
    expect(s.activeTourId).toBeNull();
    expect(s.tourActive).toBe(false);
    expect(s.tourCompletion.nav).toBe(true);
    expect(s.tourCompleted).toBe(true);
    expect(s.tourResume.nav).toBeUndefined();
  });

  it('completeTour behaves like dismiss for persistence (marks seen)', () => {
    useUIStore.getState().launchTour('designer');
    useUIStore.getState().completeTour();
    const s = useUIStore.getState();
    expect(s.activeTourId).toBeNull();
    expect(s.tourCompletion.designer).toBe(true);
    // The nav shim is unaffected by a designer-tour completion.
    expect(s.tourCompleted).toBe(false);
  });

  it('isTourCompleted reflects the per-tour flag', () => {
    expect(useUIStore.getState().isTourCompleted('designer')).toBe(false);
    useUIStore.getState().launchTour('designer');
    useUIStore.getState().completeTour();
    expect(useUIStore.getState().isTourCompleted('designer')).toBe(true);
  });

  it('legacy startTour/skipTour shims still drive the nav tour', () => {
    useUIStore.getState().startTour();
    expect(useUIStore.getState().tourActive).toBe(true);
    expect(useUIStore.getState().activeTourId).toBe('nav');
    useUIStore.getState().skipTour();
    expect(useUIStore.getState().tourActive).toBe(false);
    expect(useUIStore.getState().tourCompleted).toBe(true);
  });

  it('advanceTour is a no-op when no tour is active', () => {
    useUIStore.getState().advanceTour(5);
    expect(useUIStore.getState().tourStepIndex).toBe(0);
    expect(useUIStore.getState().activeTourId).toBeNull();
  });

  it('launching the guided-build tour activates the WorkflowStepper (tourActive)', () => {
    // The dashboard layout shows the Media→…→Schedules stepper while
    // `tourActive` is true. It must light up for the guided build too, not
    // only the nav tour.
    useUIStore.getState().launchTour('guided-build');
    const s = useUIStore.getState();
    expect(s.activeTourId).toBe('guided-build');
    expect(s.tourActive).toBe(true);
    // But the nav-specific completion shim must NOT be flipped by it.
    expect(s.tourCompleted).toBe(false);
  });

  it('guided-build completion is tracked independently of nav/designer', () => {
    useUIStore.getState().launchTour('guided-build');
    useUIStore.getState().advanceTour(5); // 5-step tour
    useUIStore.getState().completeTour();
    const s = useUIStore.getState();
    expect(s.activeTourId).toBeNull();
    expect(s.tourActive).toBe(false);
    expect(s.isTourCompleted('guided-build')).toBe(true);
    expect(s.isTourCompleted('nav')).toBe(false);
    // The legacy nav shim is untouched by a guided-build completion.
    expect(s.tourCompleted).toBe(false);
  });

  it('hasTourLaunched tracks the guided-build session flag for launcher coordination', () => {
    expect(useUIStore.getState().hasTourLaunched('guided-build')).toBe(false);
    useUIStore.getState().launchTour('guided-build');
    expect(useUIStore.getState().hasTourLaunched('guided-build')).toBe(true);
  });

  // ---- tourOffered: the persisted once-per-browser auto-offer guard ------

  it('launchTour marks the tour offered — the persisted auto-offer guard', () => {
    expect(useUIStore.getState().tourOffered.nav).toBeUndefined();
    useUIStore.getState().launchTour('nav');
    expect(useUIStore.getState().tourOffered.nav).toBe(true);
  });

  it('a manual restart launch also marks offered', () => {
    useUIStore.getState().launchTour('designer', { restart: true });
    expect(useUIStore.getState().tourOffered.designer).toBe(true);
  });

  it('offered stays true for an ABANDONED tour even though completion never set', () => {
    useUIStore.getState().launchTour('composition');
    // Simulate abandonment: a reload nulls the active tour WITHOUT
    // complete/dismiss (mirrors onRehydrateStorage's clean-closed reset).
    useUIStore.setState({
      activeTourId: null,
      tourStepIndex: 0,
      tourActive: false,
    });
    const s = useUIStore.getState();
    expect(s.tourOffered.composition).toBe(true);
    expect(s.tourCompletion.composition).toBeUndefined();
  });

  it('offered survives completion and dismissal (never cleared)', () => {
    useUIStore.getState().launchTour('nav');
    useUIStore.getState().dismissTour();
    expect(useUIStore.getState().tourOffered.nav).toBe(true);
    useUIStore.getState().launchTour('designer');
    useUIStore.getState().completeTour();
    expect(useUIStore.getState().tourOffered.designer).toBe(true);
  });

  it('tourOffered is part of the persisted (partialized) slice', () => {
    useUIStore.getState().launchTour('nav');
    const { partialize } = useUIStore.persist.getOptions();
    expect(partialize).toBeDefined();
    const slice = partialize!(useUIStore.getState()) as Record<string, unknown>;
    expect(slice.tourOffered).toEqual({ nav: true });
    // The sibling persistence flags remain in the slice too.
    expect(slice).toHaveProperty('tourCompletion');
    expect(slice).toHaveProperty('tourResume');
  });
});
