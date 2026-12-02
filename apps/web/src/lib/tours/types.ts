'use client';

import type { TourId } from '@/stores/uiStore';

/**
 * Snapshot of the things a behaviour-driven tour can react to. Built once
 * per render by the TourEngine and passed to each step's `isComplete`
 * predicate so a step can auto-advance the moment the user actually
 * performs the action it describes (navigates to a route, creates an
 * entity, …) — item 22's "react to what the user does, don't force a
 * linear click-through".
 *
 * Kept deliberately small and serialisable-ish (counts + the current
 * pathname) so predicates stay pure and trivially testable.
 */
export interface TourBehaviourContext {
  /** Current pathname from next/navigation `usePathname()`. */
  pathname: string | null;
  /** Number of designs currently loaded in the designs store. */
  designCount: number;
  /** Number of playlists currently loaded. */
  playlistCount: number;
  /** Number of screens currently loaded. */
  screenCount: number;
  /** Number of compositions currently loaded. */
  compositionCount: number;
  /** Number of media items currently loaded. */
  mediaCount: number;
  /**
   * Designer-only signals. Undefined outside the designer. Lets the
   * designer sub-tour advance when the user actually adds an element or
   * opens the properties panel rather than only on a Next click.
   */
  designer?: {
    /** Count of elements on the canvas (layer tree length). */
    elementCount: number;
    /** Whether at least one element is selected (properties panel shows). */
    hasSelection: boolean;
  };
}

/**
 * A single step in a tour. `target` is the `data-tour-id` of the element
 * to spotlight. `isComplete` is the behaviour predicate — when it returns
 * true the engine auto-advances to the next step (or celebrates, on the
 * last step). `matchStep` lets the engine JUMP the user to whichever step
 * matches their current context on (re)launch, so resuming or arriving
 * mid-flow lands on the relevant step instead of step 0.
 */
export interface TourStep {
  /** Stable id, also used as the i18n sub-key under the tour namespace. */
  id: string;
  /** `data-tour-id` value of the element to spotlight. */
  target: string;
  /** i18n key (relative to the tour's namespace) for the step title. */
  titleKey: string;
  /** i18n key (relative to the tour's namespace) for the step body. */
  bodyKey: string;
  /**
   * Optional route to navigate to when this step opens, IF the engine is
   * allowed to navigate. The nav tour points each step at a section route;
   * the designer sub-tour stays put (no routeHint).
   */
  routeHint?: string;
  /**
   * Marks a step whose `target` lives in the left sidebar. On viewports
   * below `md` the sidebar is a fixed translateX drawer that defaults
   * CLOSED (`-translate-x-full`), so its links measure off-screen. When a
   * sidebar-bound step is active the engine opens the mobile drawer first
   * so the anchored <li> is on-screen, then closes it again when the tour
   * completes/dismisses. Backward-compatible: absent on designer steps and
   * any non-sidebar target (treated as false).
   */
  sidebarTarget?: boolean;
  /**
   * Behaviour predicate. Returns true once the user has done the thing
   * this step describes — the engine then auto-advances. Pure function of
   * the behaviour context; no side effects.
   */
  isComplete?: (ctx: TourBehaviourContext) => boolean;
}

/**
 * A complete tour definition. `namespace` is the i18n message namespace
 * whose keys back every step's title/body plus the chrome
 * (`<namespace>.step`, `<namespace>.skip`, …). `allowNavigation` gates
 * whether the engine may push routeHints (true for the global nav tour,
 * false for the in-context designer tour).
 */
export interface TourDefinition {
  id: TourId;
  namespace: string;
  allowNavigation: boolean;
  steps: TourStep[];
}
