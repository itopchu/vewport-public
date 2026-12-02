'use client';

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

/** Windows-Explorer-style list view modes. `details` = dense rows,
 *  `icons` = visual-preview grid. Chosen per section, not globally. */
export type ViewMode = 'details' | 'icons';

/** Ascending / descending — the two non-default states a sortable column
 *  cycles through (a third click clears back to the section's default order). */
export type SortDirection = 'asc' | 'desc';

/** A section's current explicit sort, or absent for the section's default
 *  (usually newest/most-recently-updated first). `sortBy` is the column key
 *  the page defines (e.g. 'name', 'itemCount') — opaque to the store. */
export interface SortState {
  sortBy: string;
  sortOrder: SortDirection;
}

/**
 * Identifier for a registered tour. The engine is generic — any number
 * of tours can be defined (see lib/tours) and driven by the same store
 * machinery. `nav` is the global Media→…→Schedules walkthrough; `designer`
 * is the in-context canvas sub-tour; `guided-build` is the behaviour-driven
 * "build your first content" walkthrough launched from the welcome handoff.
 * `composition` and `video-wall` are the in-context editor sub-tours for the
 * composition and video-wall canvases (mirroring `designer`).
 * Add new ids here as tours are added.
 */
export type TourId =
  | 'nav'
  | 'designer'
  | 'guided-build'
  | 'composition'
  | 'video-wall';

/**
 * Identifier for a peak-end milestone (Phase 5, ADR 192) — a one-time
 * celebratory moment fired on the FIRST occurrence of a meaningful action.
 * Add new ids here as milestones are added; `MilestoneDialog` consumers
 * gate on `isMilestoneSeen`/`markMilestoneSeen` below so each ever fires
 * once per browser — same shape as the tour flags, deliberately NOT the
 * org's `onboardingCompletedAt` (that is shared org-wide and would
 * suppress the celebration for every other member).
 */
export type MilestoneId =
  | 'first-playlist-published'
  | 'first-schedule-live'
  | 'tour-completed';

export const LEFT_PANEL_MIN = 180;
export const LEFT_PANEL_MAX = 480;
export const LEFT_PANEL_DEFAULT = 240;
export const RIGHT_PANEL_MIN = 220;
export const RIGHT_PANEL_MAX = 560;
export const RIGHT_PANEL_DEFAULT = 288;

/** Max recent-search entries kept per section (Phase 5, ADR 192). */
export const RECENT_SEARCHES_MAX = 5;

interface UIState {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;

  mobileDrawerOpen: boolean;
  setMobileDrawerOpen: (open: boolean) => void;
  toggleMobileDrawer: () => void;

  designerLeftPanelWidth: number;
  designerRightPanelWidth: number;
  setDesignerLeftPanelWidth: (px: number) => void;
  setDesignerRightPanelWidth: (px: number) => void;

  /** Designer sidebar fold state. Folded = thin icon rail instead of
   *  the full panel. Persisted so a folded rail survives reloads
   *  (so the operator's chosen workspace shape is sticky). Default
   *  UNFOLDED so first-time users see the elements + properties
   *  panels expanded and discoverable. */
  designerLeftPanelFolded: boolean;
  designerRightPanelFolded: boolean;
  setDesignerLeftPanelFolded: (folded: boolean) => void;
  setDesignerRightPanelFolded: (folded: boolean) => void;
  toggleDesignerLeftPanelFolded: () => void;
  toggleDesignerRightPanelFolded: () => void;

  propertySectionOpen: Record<string, boolean>;
  setPropertySectionOpen: (key: string, open: boolean) => void;

  /** Per-section list view mode. Keyed by a stable section id
   *  ('designs', 'media', …) so each collection remembers its own
   *  choice — switching Designs to Icons must not touch Media. */
  viewModes: Record<string, ViewMode>;
  setViewMode: (section: string, mode: ViewMode) => void;

  /** Per-section sortable-collection state (Phase 5, ADR 192). Keyed the
   *  same way as `viewModes` — a section with no entry (or `null`) uses its
   *  default order. Only collections that load their full result set
   *  client-side wire this (see `useSectionSort`); paginated collections
   *  skip it rather than sort a partial window. */
  sortStates: Record<string, SortState | null>;
  setSortState: (section: string, state: SortState | null) => void;

  /**
   * Per-section recent search terms (Phase 5, ADR 192 — search recovery).
   * Keyed the same way as `viewModes`/`sortStates`. Newest first, capped at
   * `RECENT_SEARCHES_MAX`, deduplicated case-insensitively. Persisted so a
   * reload doesn't lose the operator's search history.
   */
  recentSearches: Record<string, string[]>;
  /** Records `query` as the most recent search for `section` (no-op for a
   *  blank query). */
  addRecentSearch: (section: string, query: string) => void;
  /** Clears the recent-search history for one section. */
  clearRecentSearches: (section: string) => void;

  /** One-time music-licensing notice. Shown the first time an operator
   *  enables audio (unmutes a video or sets a composition's background
   *  audio track) and dismissed forever once acknowledged. Persisted so
   *  the operator only sees the legal reminder once. */
  audioLicenseNoticeDismissed: boolean;
  dismissAudioLicenseNotice: () => void;

  /** Designer canvas rulers (top + left). Default ON because the
   *  rulers are an information channel a first-time user expects in
   *  any modern design tool. Toggle via View menu (M-V → R) or by
   *  Ctrl+Shift+R. */
  rulersVisible: boolean;
  toggleRulers: () => void;
  setRulersVisible: (visible: boolean) => void;

  /**
   * Per-quota dismissal state for the gentle "approaching limit" expansion
   * banner. Maps a usage kind ('screens' | 'storageBytes') → the
   * 10%-wide usage BAND the user dismissed it at (80 or 90). Persisted so a
   * dismissal sticks across reloads, but it RE-ARMS when usage climbs into a
   * higher band: a banner dismissed at 80–89% reappears at ≥ 90% because the
   * stored band (80) is now below the current band (90). Cleared back below
   * 80% (or ≥ 100%, where the hard upgrade prompt takes over) so the next
   * approach starts fresh. The banner never blocks anything.
   */
  approachingLimitDismissals: Record<string, number>;
  /** Record that the banner for `kind` was dismissed at the given usage band. */
  dismissApproachingLimit: (kind: string, band: number) => void;

  /**
   * Billing-cycle preference for the pricing UI (plan cards + comparison).
   * Shared here — rather than lifted through the billing page — so the
   * segmented toggle and every plan card read one source of truth. Display-
   * only: annual checkout is gated separately on a configured annual price
   * and otherwise shows "coming soon"; flipping this never starts a charge.
   * Persisted so the chosen cycle survives a reload.
   */
  billingCycle: 'monthly' | 'annual';
  setBillingCycle: (cycle: 'monthly' | 'annual') => void;

  /**
   * Generic, behaviour-driven tour engine state.
   *
   * The same machinery drives every tour (global nav walkthrough,
   * designer sub-tour, …). At most one tour is active at a time —
   * `activeTourId` names it (or null when none is running) and
   * `tourStepIndex` is its current step.
   *
   * Two flavours of persistence per tour:
   *   - `tourCompletion[id]` = the tour has been seen-through or
   *     dismissed; gates the first-run auto-offer so it never nags.
   *   - `tourResume[id]` = the step the user was last on. A refresh
   *     mid-tour resumes here instead of restarting at step 0. Cleared
   *     on completion/dismissal.
   *
   * `launchTour` opens a tour (resuming from `tourResume` unless told to
   * restart). `advanceTour` moves forward (clamped to the supplied step
   * count); behaviour-driven auto-advance and the manual Next button both
   * call it. `goToTourStep` jumps to an exact step (used by behaviour
   * detection that maps a route/state directly to a step). `completeTour`
   * and `dismissTour` both end the active tour and mark it completed; the
   * only difference is intent/telemetry, kept separate for clarity.
   */
  activeTourId: TourId | null;
  tourStepIndex: number;
  /** Per-tour "seen it" flag. Persisted. */
  tourCompletion: Partial<Record<TourId, boolean>>;
  /** Per-tour last-viewed step, for refresh-resume. Persisted. */
  tourResume: Partial<Record<TourId, number>>;
  /**
   * Per-tour "has ever been shown in this browser" flag. Persisted, set by
   * `launchTour` on EVERY launch (auto-offer or manual replay) and never
   * cleared. Auto-offer sites gate on it so a tour auto-fires at most once
   * per browser — even when the user ABANDONS it mid-way (navigates off /
   * reloads without completing or dismissing, which leaves `tourCompletion`
   * unset and would otherwise re-arm the auto-offer forever). Manual entry
   * points (help menus, TourSettingsCard, EmptyStateHelp) never read it, so
   * explicit relaunch always works.
   */
  tourOffered: Partial<Record<TourId, boolean>>;
  /**
   * Session-scoped "this tour has been launched at least once since the page
   * loaded" set. NOT persisted — it resets every full load on purpose. Its
   * job is to coordinate the TWO launchers of the nav tour
   * (<WelcomeLauncher> on welcome finish/skip, and <OnboardingTourLauncher>
   * on first-run auto-fire) so the auto-launcher BAILS once the welcome
   * handoff has already launched nav — even during the brief
   * `activeTourId === null` window between the welcome closing and the tour
   * opening, where `activeTourId`/`tourCompletion` checks alone wouldn't
   * catch it. `launchTour` records into this; `hasTourLaunched` reads it.
   */
  launchedTours: Partial<Record<TourId, boolean>>;
  launchTour: (id: TourId, opts?: { restart?: boolean }) => void;
  /** True if `id` has been launched at least once this session. */
  hasTourLaunched: (id: TourId) => boolean;
  advanceTour: (stepCount: number) => void;
  goBackTour: () => void;
  goToTourStep: (index: number) => void;
  completeTour: () => void;
  dismissTour: () => void;
  isTourCompleted: (id: TourId) => boolean;

  /**
   * Peak-end milestone celebrations (Phase 5, ADR 192). `milestonesSeen`
   * persists like `tourCompletion` — a milestone fires its `MilestoneDialog`
   * at most once per browser, ever. Producers call `markMilestoneSeen`
   * themselves the instant the condition first becomes true (not on dialog
   * close) so an abandoned/refreshed dialog never re-fires.
   */
  milestonesSeen: Partial<Record<MilestoneId, boolean>>;
  markMilestoneSeen: (id: MilestoneId) => void;
  isMilestoneSeen: (id: MilestoneId) => boolean;

  /**
   * Backward-compatible shims for the original single-tour API. They map
   * onto the generic engine targeting the `nav` tour. Existing callers
   * (topbar "?" button, TourSettingsCard, OnboardingTour) keep working
   * unchanged.
   *
   * `tourActive` is true only when the `nav` tour is the active one.
   * `tourCompleted` reflects the `nav` tour's completion flag.
   */
  tourCompleted: boolean;
  tourActive: boolean;
  startTour: () => void;
  nextTourStep: () => void;
  prevTourStep: () => void;
  finishTour: () => void;
  skipTour: () => void;

  /** WorkflowStepper visibility. Hidden by default for normal
   *  browsing — the 5-step Media→Designs→Playlists→Screens→Schedules
   *  bar is wayfinding for first-creation flows, not persistent
   *  chrome. The stepper auto-shows when `tourActive` is true
   *  (onboarding) and stays hidden otherwise unless the user
   *  pins it via the topbar's "Show setup checklist" toggle.
   *  Persisted so the user's preference survives reloads. */
  stepperPinned: boolean;
  setStepperPinned: (pinned: boolean) => void;
  toggleStepperPinned: () => void;

  /** Persist-rehydration completion flag. False on first paint
   *  (server-render and pre-hydration client render); flips to true
   *  inside `onRehydrateStorage` once localStorage has been merged
   *  in. Components that render persisted UI state should gate on
   *  this to avoid SSR/CSR layout mismatches (e.g. sidebar width
   *  flipping from default to user-collapsed on first mount). */
  /** Color theme. Dark is the product default; the token system
   *  (globals.css) ships a complete `[data-theme="light"]` override,
   *  so flipping this is all that's needed. Persisted. */
  theme: 'dark' | 'light';
  setTheme: (theme: 'dark' | 'light') => void;
  toggleTheme: () => void;

  hydrated: boolean;
  markHydrated: () => void;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export const useUIStore = create<UIState>()(
  persist(
    (set, get) => ({
      sidebarCollapsed: false,
      toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),

      mobileDrawerOpen: false,
      setMobileDrawerOpen: (mobileDrawerOpen) => set({ mobileDrawerOpen }),
      toggleMobileDrawer: () => set({ mobileDrawerOpen: !get().mobileDrawerOpen }),

      designerLeftPanelWidth: LEFT_PANEL_DEFAULT,
      designerRightPanelWidth: RIGHT_PANEL_DEFAULT,
      setDesignerLeftPanelWidth: (px) =>
        set({ designerLeftPanelWidth: clamp(Math.round(px), LEFT_PANEL_MIN, LEFT_PANEL_MAX) }),
      setDesignerRightPanelWidth: (px) =>
        set({ designerRightPanelWidth: clamp(Math.round(px), RIGHT_PANEL_MIN, RIGHT_PANEL_MAX) }),

      designerLeftPanelFolded: false,
      designerRightPanelFolded: false,
      setDesignerLeftPanelFolded: (designerLeftPanelFolded) =>
        set({ designerLeftPanelFolded }),
      setDesignerRightPanelFolded: (designerRightPanelFolded) =>
        set({ designerRightPanelFolded }),
      toggleDesignerLeftPanelFolded: () =>
        set({ designerLeftPanelFolded: !get().designerLeftPanelFolded }),
      toggleDesignerRightPanelFolded: () =>
        set({ designerRightPanelFolded: !get().designerRightPanelFolded }),

      propertySectionOpen: {},
      setPropertySectionOpen: (key, open) =>
        set((state) => ({
          propertySectionOpen: { ...state.propertySectionOpen, [key]: open },
        })),

      viewModes: {},
      setViewMode: (section, mode) =>
        set((state) => ({
          viewModes: { ...state.viewModes, [section]: mode },
        })),

      sortStates: {},
      setSortState: (section, sortState) =>
        set((state) => ({
          sortStates: { ...state.sortStates, [section]: sortState },
        })),

      recentSearches: {},
      addRecentSearch: (section, query) => {
        const trimmed = query.trim();
        if (!trimmed) return;
        set((state) => {
          const existing = state.recentSearches[section] ?? [];
          const deduped = existing.filter(
            (q) => q.toLowerCase() !== trimmed.toLowerCase(),
          );
          return {
            recentSearches: {
              ...state.recentSearches,
              [section]: [trimmed, ...deduped].slice(0, RECENT_SEARCHES_MAX),
            },
          };
        });
      },
      clearRecentSearches: (section) =>
        set((state) => ({
          recentSearches: { ...state.recentSearches, [section]: [] },
        })),

      audioLicenseNoticeDismissed: false,
      dismissAudioLicenseNotice: () =>
        set({ audioLicenseNoticeDismissed: true }),

      rulersVisible: true,
      toggleRulers: () => set({ rulersVisible: !get().rulersVisible }),
      setRulersVisible: (rulersVisible) => set({ rulersVisible }),

      approachingLimitDismissals: {},
      dismissApproachingLimit: (kind, band) =>
        set((state) => ({
          approachingLimitDismissals: {
            ...state.approachingLimitDismissals,
            [kind]: band,
          },
        })),

      billingCycle: 'monthly',
      setBillingCycle: (billingCycle) => set({ billingCycle }),

      activeTourId: null,
      tourStepIndex: 0,
      tourCompletion: {},
      tourResume: {},
      tourOffered: {},
      launchedTours: {},
      // Mirror fields for the legacy single-tour API. Kept in sync by the
      // generic actions below — `Object.assign`-based merges in zustand v4
      // would flatten getters into stale values, so these are real data
      // fields rather than computed accessors.
      tourActive: false,
      tourCompleted: false,
      launchTour: (id, opts) => {
        const resumeAt = opts?.restart ? 0 : get().tourResume[id] ?? 0;
        // A restart begins from the top: reset the step AND drop the stored
        // resume point. It deliberately does NOT clear `tourCompletion` —
        // a manual replay that gets abandoned must never re-arm the
        // first-run auto-offer (the old restart-clears-completion behaviour
        // re-entered the nag loop). Manual entry points don't read the
        // completion flag, so replay always works regardless.
        let nextResume = get().tourResume;
        if (opts?.restart) {
          const { [id]: _dropped, ...remaining } = nextResume;
          nextResume = remaining;
        }
        set({
          activeTourId: id,
          tourStepIndex: Math.max(0, resumeAt),
          tourResume: nextResume,
          // Persisted forever: this tour has been SHOWN in this browser at
          // least once (auto-offer or manual). Auto-offer sites gate on it —
          // see `tourOffered` above.
          tourOffered: { ...get().tourOffered, [id]: true },
          // Mark launched THIS SESSION so a second launcher (welcome handoff
          // vs. auto-fire) short-circuits — see `launchedTours` above.
          launchedTours: { ...get().launchedTours, [id]: true },
          // The WorkflowStepper (Media→…→Schedules wayfinding) is relevant for
          // BOTH the nav walkthrough and the guided build — show it for either.
          tourActive: id === 'nav' || id === 'guided-build',
          tourCompleted: get().tourCompletion.nav === true,
        });
      },
      hasTourLaunched: (id) => get().launchedTours[id] === true,
      advanceTour: (stepCount) => {
        const id = get().activeTourId;
        if (!id) return;
        const next = Math.min(stepCount - 1, get().tourStepIndex + 1);
        set({
          tourStepIndex: next,
          tourResume: { ...get().tourResume, [id]: next },
        });
      },
      goBackTour: () => {
        const id = get().activeTourId;
        if (!id) return;
        const prev = Math.max(0, get().tourStepIndex - 1);
        set({
          tourStepIndex: prev,
          tourResume: { ...get().tourResume, [id]: prev },
        });
      },
      goToTourStep: (index) => {
        const id = get().activeTourId;
        if (!id) return;
        const clamped = Math.max(0, index);
        set({
          tourStepIndex: clamped,
          tourResume: { ...get().tourResume, [id]: clamped },
        });
      },
      completeTour: () => {
        const id = get().activeTourId;
        if (!id) {
          set({ activeTourId: null, tourStepIndex: 0, tourActive: false });
          return;
        }
        const { [id]: _dropped, ...remainingResume } = get().tourResume;
        const nextCompletion = { ...get().tourCompletion, [id]: true };
        set({
          activeTourId: null,
          tourStepIndex: 0,
          tourCompletion: nextCompletion,
          tourResume: remainingResume,
          tourActive: false,
          tourCompleted: nextCompletion.nav === true,
        });
      },
      dismissTour: () => {
        // Same persistence outcome as completeTour — once dismissed a tour
        // is "seen" and never auto-offered again — but kept as its own
        // action so call sites read clearly and future telemetry can split.
        const id = get().activeTourId;
        if (!id) {
          set({ activeTourId: null, tourStepIndex: 0, tourActive: false });
          return;
        }
        const { [id]: _dropped, ...remainingResume } = get().tourResume;
        const nextCompletion = { ...get().tourCompletion, [id]: true };
        set({
          activeTourId: null,
          tourStepIndex: 0,
          tourCompletion: nextCompletion,
          tourResume: remainingResume,
          tourActive: false,
          tourCompleted: nextCompletion.nav === true,
        });
      },
      isTourCompleted: (id) => get().tourCompletion[id] === true,

      milestonesSeen: {},
      markMilestoneSeen: (id) =>
        set((state) => ({
          milestonesSeen: { ...state.milestonesSeen, [id]: true },
        })),
      isMilestoneSeen: (id) => get().milestonesSeen[id] === true,

      // ---- Backward-compatible single-tour shims (target: 'nav') -------
      startTour: () => get().launchTour('nav', { restart: true }),
      nextTourStep: () => get().advanceTour(Number.MAX_SAFE_INTEGER),
      prevTourStep: () => get().goBackTour(),
      finishTour: () => get().completeTour(),
      skipTour: () => get().dismissTour(),

      stepperPinned: false,
      setStepperPinned: (stepperPinned) => set({ stepperPinned }),
      toggleStepperPinned: () => set({ stepperPinned: !get().stepperPinned }),

      theme: 'dark',
      setTheme: (theme) => set({ theme }),
      toggleTheme: () =>
        set({ theme: get().theme === 'dark' ? 'light' : 'dark' }),

      hydrated: false,
      markHydrated: () => set({ hydrated: true }),
    }),
    {
      name: 'vewport.ui',
      storage: createJSONStorage(() =>
        typeof window === 'undefined'
          ? { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
          : window.localStorage,
      ),
      partialize: (state) => ({
        sidebarCollapsed: state.sidebarCollapsed,
        designerLeftPanelWidth: state.designerLeftPanelWidth,
        designerRightPanelWidth: state.designerRightPanelWidth,
        designerLeftPanelFolded: state.designerLeftPanelFolded,
        designerRightPanelFolded: state.designerRightPanelFolded,
        propertySectionOpen: state.propertySectionOpen,
        viewModes: state.viewModes,
        sortStates: state.sortStates,
        recentSearches: state.recentSearches,
        audioLicenseNoticeDismissed: state.audioLicenseNoticeDismissed,
        rulersVisible: state.rulersVisible,
        // Persisted so a dismissed expansion banner stays dismissed across
        // reloads — but the band-comparison re-arm logic still re-shows it
        // once usage climbs into a higher 10% band.
        approachingLimitDismissals: state.approachingLimitDismissals,
        billingCycle: state.billingCycle,
        theme: state.theme,
        // Per-tour completion is persisted so a finished/dismissed tour
        // never auto-offers again. `tourResume` is ALSO persisted, but note
        // its reach shrank with `tourOffered`: auto-offers fire at most once
        // per browser, and every manual relaunch entry point passes
        // restart:true (which resets to step 0 and clears the resume point) —
        // so a mid-tour refresh does NOT auto-reopen the tour; the user
        // re-enters via a help-menu relaunch, from the start. The legacy
        // `tourCompleted` boolean is kept persisted too so an old
        // localStorage blob still suppresses the nav auto-offer after the
        // generic-engine migration.
        tourCompletion: state.tourCompletion,
        tourResume: state.tourResume,
        // `tourOffered` is persisted so an auto-offer happens at most ONCE
        // per browser, ever — even for a tour the user abandoned mid-way
        // (where `tourCompletion` never gets set).
        tourOffered: state.tourOffered,
        tourCompleted: state.tourCompleted,
        // Peak-end milestones: persisted so a celebration fires at most once
        // per browser, ever — mirrors tourCompletion's reach exactly.
        milestonesSeen: state.milestonesSeen,
        // activeTourId + tourStepIndex are session-only — the resume step
        // lives in `tourResume` and is re-applied by launchTour, so a
        // refresh never re-pops the overlay unbidden.
        // stepperPinned IS persisted: a user who pinned the setup
        // checklist on Monday should still see it on Tuesday until
        // they explicitly dismiss it.
        stepperPinned: state.stepperPinned,
      }),
      // Flips `hydrated` true after localStorage merges in. The
      // sidebar + dashboard layout read `hydrated` and use the
      // server-default width during the pre-hydration paint, then
      // animate to the persisted width once it's available — no
      // layout jump on first load.
      onRehydrateStorage: () => (state) => {
        if (state) {
          // Migrate a pre-generic-engine blob: the old store persisted a
          // single `tourCompleted` boolean for the nav tour. Seed the new
          // per-tour map from it so returning users aren't re-onboarded.
          if (state.tourCompleted && state.tourCompletion?.nav !== true) {
            state.tourCompletion = { ...state.tourCompletion, nav: true };
          }
          // A persisted `activeTourId`/`tourStepIndex` is never carried in
          // (session-only); guarantee a clean closed state on load so the
          // overlay only appears via an explicit launch / auto-offer.
          state.activeTourId = null;
          state.tourStepIndex = 0;
          state.tourActive = false;
        }
        state?.markHydrated();
      },
    },
  ),
);

/**
 * Convenience selector for the one-time audio-licensing notice. Treats the
 * notice as "dismissed" until the persisted store has rehydrated, so the
 * pre-hydration paint never flashes the notice before localStorage is read
 * (avoids an SSR/CSR mismatch). Once hydrated it reflects the real flag.
 */
export function useAudioLicenseNotice(): {
  dismissed: boolean;
  dismiss: () => void;
} {
  const hydrated = useUIStore((s) => s.hydrated);
  const dismissedFlag = useUIStore((s) => s.audioLicenseNoticeDismissed);
  const dismiss = useUIStore((s) => s.dismissAudioLicenseNotice);
  return { dismissed: !hydrated || dismissedFlag, dismiss };
}
