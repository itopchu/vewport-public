'use client';

/**
 * TourEngine — the generic, behaviour-driven tour overlay.
 *
 * Drives ANY registered tour (global nav walkthrough, designer sub-tour)
 * from a single `TourDefinition` (steps[] + a current step index in the
 * uiStore). Replaces the original hand-rolled, linear OnboardingTour with
 * a non-forcing engine (operator requirement item 22):
 *
 *   - NON-MODAL spotlight. The dim layer is `pointer-events-none` so the
 *     user can keep clicking the page underneath and just ignore the tour.
 *     Only the tooltip card itself is interactive.
 *   - DISMISSABLE + RESUMABLE at any step. Esc / Skip closes it; the step
 *     is persisted (uiStore.tourResume) so a refresh resumes where they
 *     were, and `dismissTour` marks it seen so it never nags.
 *   - BEHAVIOUR-DRIVEN auto-advance. Each step carries an `isComplete`
 *     predicate over a live behaviour context (route + entity counts +
 *     designer signals). When the user actually performs the step's action
 *     (navigates to its route, creates the entity, adds an element…) the
 *     engine advances automatically — manual Next/Back stays as a fallback.
 *
 * The visual treatment (spotlight outline + dimmed vignette + tooltip card)
 * is carried over from the previous OnboardingTour so the look is unchanged.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ArrowLeft, ArrowRight, PartyPopper, X } from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import { getTour, type TourBehaviourContext } from '@/lib/tours';
import { useTourBehaviorContext } from '@/hooks/useTourBehaviorContext';
import { MilestoneDialog } from '@/components/shared/MilestoneDialog';

const TOOLTIP_WIDTH = 320; // px — desktop max; clamped to the viewport below
const TOOLTIP_GAP = 16; // px from the highlighted element
const VIEWPORT_MARGIN = 16; // px — min gap between the card and any edge
// Estimate used before the card has measured its real height (first paint of
// a step). The card re-measures after mount and the position recomputes, so
// this only governs the very first frame.
const TOOLTIP_ESTIMATED_HEIGHT = 200; // px
// Below this width a tooltip beside a full-width drawer row has nowhere to go,
// so the card docks as a bottom sheet spanning (nearly) the whole width.
const BOTTOM_SHEET_MAX_WIDTH = 420; // px
// Matches the sidebar's `md` breakpoint (Tailwind md = 768px): below it the
// sidebar is an off-screen translateX drawer, so sidebar-bound steps must
// open the drawer to be measurable/visible.
const MOBILE_QUERY = '(max-width: 767px)';
// Defensive guard: how long the engine waits for the FIRST step's anchor to
// appear before concluding the tour was launched on the wrong route and
// no-opping it. The rest of the engine polls for anchors every 200ms; this
// window covers a couple of mount/layout frames plus a routeHint push landing.
const FIRST_ANCHOR_GRACE_MS = 600;

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** Computed card placement: where to pin the tooltip and how wide it is. */
interface TooltipPlacement {
  top: number;
  left: number;
  width: number;
}

export function TourEngine(): JSX.Element | null {
  const activeTourId = useUIStore((s) => s.activeTourId);
  const ctx = useTourBehaviorContext();
  const isMilestoneSeen = useUIStore((s) => s.isMilestoneSeen);
  const markMilestoneSeen = useUIStore((s) => s.markMilestoneSeen);
  const tMilestones = useTranslations('milestones.tourCompleted');
  // Peak-end milestone (Phase 5, ADR 192): lifted OUT of <ActiveTour> so it
  // survives that component's unmount — `complete()` clears `activeTourId`
  // the instant Finish is pressed, which would otherwise tear the dialog
  // down before it ever painted.
  const [showTourMilestone, setShowTourMilestone] = useState(false);

  const handleNavTourFinished = (): void => {
    if (isMilestoneSeen('tour-completed')) return;
    markMilestoneSeen('tour-completed');
    setShowTourMilestone(true);
  };

  return (
    <>
      {activeTourId && (
        // Keyed remount per tour so step refs/effects reset cleanly between
        // the nav tour and the designer sub-tour.
        <ActiveTour
          key={activeTourId}
          ctx={ctx}
          onNavTourFinished={handleNavTourFinished}
        />
      )}
      {showTourMilestone && (
        <MilestoneDialog
          icon={PartyPopper}
          title={tMilestones('title')}
          description={tMilestones('description')}
          ctaLabel={tMilestones('cta')}
          onCta={() => setShowTourMilestone(false)}
          testId="milestone-tour-completed"
        />
      )}
    </>
  );
}

function ActiveTour({
  ctx,
  onNavTourFinished,
}: {
  ctx: TourBehaviourContext;
  onNavTourFinished: () => void;
}): JSX.Element | null {
  const router = useRouter();
  const pathname = usePathname();
  const activeTourId = useUIStore((s) => s.activeTourId);
  const stepIndex = useUIStore((s) => s.tourStepIndex);
  const advance = useUIStore((s) => s.advanceTour);
  const goBack = useUIStore((s) => s.goBackTour);
  const complete = useUIStore((s) => s.completeTour);
  const dismiss = useUIStore((s) => s.dismissTour);
  const setMobileDrawerOpen = useUIStore((s) => s.setMobileDrawerOpen);

  // The definition is stable for the life of the active tour.
  const tour = useMemo(
    () => (activeTourId ? getTour(activeTourId) : null),
    [activeTourId],
  );

  const t = useTranslations(tour?.namespace ?? 'onboarding.nav');
  const tChrome = useTranslations('onboarding');

  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const primaryButtonRef = useRef<HTMLButtonElement | null>(null);
  // The card measures its own height after layout so the positioner can clamp
  // the BOTTOM edge (and flip above the anchor when there's no room below). 0
  // until first paint — the position uses TOOLTIP_ESTIMATED_HEIGHT then.
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [cardHeight, setCardHeight] = useState<number>(0);
  // Tracks the viewport size so position math recomputes on resize/orientation
  // change (innerWidth/innerHeight are read in a useMemo, which is otherwise
  // blind to window resizes). Initialised lazily; SSR-safe.
  const [viewport, setViewport] = useState<{ w: number; h: number }>(() => ({
    w: typeof window === 'undefined' ? 0 : window.innerWidth,
    h: typeof window === 'undefined' ? 0 : window.innerHeight,
  }));
  // Auto-advance arming. `settledStepRef` is the index whose completion
  // baseline we have already captured; `baselineCompleteRef` is whether that
  // step was ALREADY complete the moment it settled (see the auto-advance
  // effect below).
  const settledStepRef = useRef<number>(-1);
  const baselineCompleteRef = useRef<boolean>(false);

  const steps = tour?.steps ?? [];
  const clampedIndex = Math.min(Math.max(0, stepIndex), Math.max(0, steps.length - 1));
  const step = steps[clampedIndex];
  const isLast = clampedIndex >= steps.length - 1;

  // ---- Navigation hint (nav tour only) --------------------------------
  // Hop to the step's route on entry IF this tour is allowed to navigate.
  // The designer sub-tour sets allowNavigation:false and never pushes.
  useEffect(() => {
    if (!tour || !tour.allowNavigation || !step?.routeHint) return;
    if (pathname === step.routeHint) return;
    router.push(step.routeHint);
    // Only push at step entry, not on every navigation event — pathname is
    // intentionally excluded so the user can navigate away mid-step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clampedIndex, tour, step?.routeHint, router]);

  // ---- Mobile drawer reveal (sidebar-bound steps) ---------------------
  // Below `md` the sidebar is a fixed translateX drawer that defaults CLOSED,
  // so its <li> anchors measure off-screen (left ≈ -260px) and the spotlight
  // would land on nothing. When the active step targets a sidebar link AND we
  // are on a mobile viewport, open the drawer so the anchor is on-screen.
  //
  // Robustness: the sidebar's own nav links close the drawer on tap
  // (`setMobileOpen(false)`), and the engine's routeHint push can race that.
  // So we don't open just once on entry — we poll on a short interval and
  // RE-OPEN the drawer whenever it has fallen closed while a sidebar step is
  // active. The drawer is restored to CLOSED when the step is no longer
  // sidebar-bound, when the viewport grows past `md`, or when the tour ends
  // (this effect's cleanup runs on unmount, which fires on complete/dismiss).
  const isSidebarStep = step?.sidebarTarget === true;
  useEffect(() => {
    if (!isSidebarStep) return;
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia(MOBILE_QUERY);
    let opened = false;
    const sync = (): void => {
      if (mql.matches) {
        opened = true;
        setMobileDrawerOpen(true);
      } else if (opened) {
        // Grew past the breakpoint after we opened it — let the drawer close
        // so the desktop rail (always visible) takes over cleanly.
        opened = false;
        setMobileDrawerOpen(false);
      }
    };
    sync();
    // Re-assert against the sidebar's own tap-to-close and any router race.
    const interval = window.setInterval(sync, 200);
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', sync);
    }
    return () => {
      window.clearInterval(interval);
      if (typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', sync);
      }
      // Leaving a sidebar step (next step, or tour end on unmount): close the
      // drawer we opened so we never strand the operator behind a backdrop.
      if (opened) setMobileDrawerOpen(false);
    };
  }, [isSidebarStep, clampedIndex, setMobileDrawerOpen]);

  // ---- Behaviour-driven auto-advance (EDGE-triggered) -----------------
  // A step advances only when the user ACTUALLY performs its action while
  // dwelling on it — never on entry, and never because the engine itself
  // navigated them to the step's own route.
  //
  // The nav tour pushes each step's `routeHint` on entry (effect above), and
  // most nav predicates are satisfied simply by being on that route. A naive
  // level-triggered check would therefore fire the instant the engine's own
  // navigation lands — racing the whole tour to the last step on launch, and
  // bouncing "Back" straight forward again. To prevent that we capture a
  // completion BASELINE once the step has SETTLED (its routeHint push has
  // landed, or it has none) and only auto-advance on a later false→true edge
  // from that baseline. A step already complete at settle time waits for the
  // user to press Next. The designer sub-tour (allowNavigation:false, with
  // action-based predicates like "added an element") still auto-advances:
  // those steps settle incomplete, so the genuine user action is the edge.
  //
  // On the LAST step we never auto-complete — the user confirms with "Got it"
  // so the tour never closes itself out from under them (non-forcing).
  useEffect(() => {
    if (!step || isLast) return;
    // Is the step's entry navigation still in flight? Mirror the navigation
    // effect's guard: it pushes whenever pathname !== routeHint.
    const navPending =
      tour?.allowNavigation === true &&
      !!step.routeHint &&
      pathname !== step.routeHint;
    if (settledStepRef.current !== clampedIndex) {
      // First settle for this step: wait for any routeHint push to land,
      // then record whether it arrived already-complete. Advance nothing yet.
      if (navPending) return;
      settledStepRef.current = clampedIndex;
      baselineCompleteRef.current = step.isComplete?.(ctx) === true;
      return;
    }
    // Settled. Only a genuine false→true transition advances; a step that
    // arrived already-complete stays put until the user clicks Next.
    if (baselineCompleteRef.current) return;
    if (step.isComplete?.(ctx) !== true) return;
    advance(steps.length);
  }, [ctx, step, isLast, advance, steps.length, clampedIndex, pathname, tour]);

  // ---- Spotlight rect tracking ----------------------------------------
  const [rect, setRect] = useState<Rect | null>(null);
  useEffect(() => {
    const target = step?.target;
    if (!target) {
      setRect(null);
      return;
    }
    const findAndMeasure = (): void => {
      const el = document.querySelector<HTMLElement>(`[data-tour-id="${target}"]`);
      if (!el) {
        setRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      // Anchor fully outside the viewport (e.g. a sidebar <li> inside a closed
      // translateX drawer measures at left ≈ -260px, or a zero-size hidden
      // element). Spotlighting it would draw the outline + tooltip off-screen,
      // so treat it as not-found: the engine falls back to its centered,
      // anchorless card instead of pointing at nothing.
      const offScreen =
        r.right <= 0 ||
        r.bottom <= 0 ||
        r.left >= window.innerWidth ||
        r.top >= window.innerHeight ||
        (r.width === 0 && r.height === 0);
      if (offScreen) {
        setRect(null);
        return;
      }
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    findAndMeasure();
    const interval = window.setInterval(findAndMeasure, 200);
    window.addEventListener('resize', findAndMeasure);
    window.addEventListener('scroll', findAndMeasure, true);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('resize', findAndMeasure);
      window.removeEventListener('scroll', findAndMeasure, true);
    };
  }, [step?.target]);

  // ---- Misplaced-tour guard (anchorless-bubble safety net) ------------
  // A tour launched on a route that has none of its anchors (e.g. the
  // designer canvas sub-tour fired from the Designs LIST, whose
  // elements/properties/canvas/save anchors only exist in the editor route)
  // would otherwise paint centered, anchorless cards pointing at nothing.
  // So: on the FIRST step ONLY, if that step is ANCHORED (a non-empty
  // `target`) and its `[data-tour-id]` element is genuinely ABSENT from the
  // DOM after a short grace window, no-op the tour instead of showing the
  // centered fallback.
  //
  // Scoping is deliberate:
  //   - First step only. Later steps are reached only after the user
  //     progressed, so their anchors were working; a transient miss on a
  //     later step must not nuke a tour mid-flight.
  //   - Anchored steps only. A step with an empty/absent `target` is an
  //     intentional centered step (the spotlight effect above already nulls
  //     `rect` for it) — that legitimate case is left untouched.
  //   - Presence, not visibility. We check `querySelector` finds the element
  //     AT ALL — not the off-screen heuristic the spotlight uses. A sidebar
  //     anchor inside a closed mobile drawer EXISTS in the DOM (just shifted
  //     off-screen), so it is not "missing"; only a wrong-route tour has no
  //     matching element anywhere.
  const isFirstStep = clampedIndex === 0;
  const firstTarget = isFirstStep ? step?.target : undefined;
  useEffect(() => {
    if (!firstTarget) return;
    if (typeof document === 'undefined') return;
    const present = (): boolean =>
      document.querySelector(`[data-tour-id="${firstTarget}"]`) !== null;
    // Already there on entry — nothing to guard against.
    if (present()) return;
    // Poll over the grace window; bail only if the anchor never appears
    // (covers a couple of mount/layout frames + a routeHint push landing).
    const deadline = Date.now() + FIRST_ANCHOR_GRACE_MS;
    const interval = window.setInterval(() => {
      if (present()) {
        window.clearInterval(interval);
        return;
      }
      if (Date.now() >= deadline) {
        window.clearInterval(interval);
        dismiss();
      }
    }, 100);
    return () => window.clearInterval(interval);
  }, [firstTarget, dismiss]);

  // ---- Viewport size tracking (drives clamp/flip recompute) -----------
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = (): void => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    onResize();
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  // ---- Esc to dismiss --------------------------------------------------
  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') dismiss();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [dismiss]);

  // ---- Focus management ------------------------------------------------
  useEffect(() => {
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    const id = window.requestAnimationFrame(() => {
      primaryButtonRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(id);
      restoreFocusRef.current?.focus?.();
      restoreFocusRef.current = null;
    };
    // Re-run when the step changes so focus follows the primary action.
  }, [clampedIndex]);

  // ---- Card height measurement (for bottom-edge clamp + flip) ---------
  // The card's height depends on the (localized, variable-length) body copy,
  // so it must be measured rather than assumed. Re-measure when the step or
  // viewport changes; a ResizeObserver keeps it fresh if the content reflows.
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const measure = (): void => setCardHeight(el.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [clampedIndex, rect, viewport.w, viewport.h]);

  // ---- Tooltip placement (clamp BOTH axes + flip + bottom sheet) ------
  // Picks the first placement that fits — right of the anchor, then left,
  // then below, then above — and clamps the final box inside the viewport so
  // it can never render off-screen. On very narrow viewports (where a card
  // beside a full-width drawer row has nowhere to go) it docks as a bottom
  // sheet. When there's no anchor (`rect` null — anchorless fallback) the card
  // is centered. The numeric math is JS layout (px is fine); no CSS sizing
  // here leaks raw px into className/inline-style tokens.
  const tooltipPosition = useMemo<TooltipPlacement | null>(() => {
    const vw = viewport.w || (typeof window === 'undefined' ? 0 : window.innerWidth);
    const vh = viewport.h || (typeof window === 'undefined' ? 0 : window.innerHeight);
    if (vw === 0 || vh === 0) return null;

    const width = Math.min(TOOLTIP_WIDTH, vw - VIEWPORT_MARGIN * 2);
    const height = cardHeight > 0 ? cardHeight : TOOLTIP_ESTIMATED_HEIGHT;
    const minLeft = VIEWPORT_MARGIN;
    const maxLeft = Math.max(minLeft, vw - width - VIEWPORT_MARGIN);
    const minTop = VIEWPORT_MARGIN;
    const maxTop = Math.max(minTop, vh - height - VIEWPORT_MARGIN);
    const clampLeft = (v: number): number => Math.min(Math.max(v, minLeft), maxLeft);
    const clampTop = (v: number): number => Math.min(Math.max(v, minTop), maxTop);

    // Bottom-sheet: on very narrow screens dock full-ish width near the
    // bottom rather than beside an element that spans the whole row.
    if (vw <= BOTTOM_SHEET_MAX_WIDTH) {
      return {
        top: clampTop(vh - height - VIEWPORT_MARGIN),
        left: clampLeft((vw - width) / 2),
        width,
      };
    }

    // No anchor → centered fallback card.
    if (!rect) {
      return {
        top: clampTop((vh - height) / 2),
        left: clampLeft((vw - width) / 2),
        width,
      };
    }

    const fitsRight = rect.left + rect.width + TOOLTIP_GAP + width + VIEWPORT_MARGIN <= vw;
    const fitsLeft = rect.left - TOOLTIP_GAP - width - VIEWPORT_MARGIN >= 0;
    const fitsBelow = rect.top + rect.height + TOOLTIP_GAP + height + VIEWPORT_MARGIN <= vh;
    // An anchor wider than half the viewport (e.g. the editor canvas) makes
    // side placement misleading — "left of the anchor" lands the bubble over
    // the PREVIOUS panel, so a left→right step sequence visually jumps
    // backwards. For huge anchors, skip the side slots and center the bubble
    // horizontally over the anchor instead.
    const hugeAnchor = rect.width > vw / 2;
    const centeredLeft = clampLeft(rect.left + rect.width / 2 - width / 2);

    if (!hugeAnchor && fitsRight) {
      return {
        top: clampTop(rect.top),
        left: clampLeft(rect.left + rect.width + TOOLTIP_GAP),
        width,
      };
    }
    if (!hugeAnchor && fitsLeft) {
      return {
        top: clampTop(rect.top),
        left: clampLeft(rect.left - TOOLTIP_GAP - width),
        width,
      };
    }
    if (fitsBelow) {
      return {
        top: clampTop(rect.top + rect.height + TOOLTIP_GAP),
        left: hugeAnchor ? centeredLeft : clampLeft(rect.left),
        width,
      };
    }
    // Last resort: above the anchor (clamp keeps it on-screen even if tight).
    return {
      top: clampTop(rect.top - TOOLTIP_GAP - height),
      left: hugeAnchor ? centeredLeft : clampLeft(rect.left),
      width,
    };
  }, [rect, cardHeight, viewport.w, viewport.h]);

  if (!tour || !step) return null;

  // Non-modal coach-mark: it dims the page and has to clear the app shell
  // (sticky chrome, the mobile nav drawer), but a focus-trapping dialog
  // (`z-modal`) legitimately covers it — hence `z-drawer`, not the old
  // hand-picked `100` that silently outranked every dialog in the app.
  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby="tour-engine-title"
      className="pointer-events-none fixed inset-0 z-drawer"
      data-testid="tour-engine"
      data-tour-id-active={tour.id}
    >
      {/* Spotlight / dim layer. pointer-events-none so the user can keep
          working with the page underneath — the tour never traps them. */}
      {rect ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute"
          style={{
            top: rect.top - 4,
            left: rect.left - 4,
            width: rect.width + 8,
            height: rect.height + 8,
            borderRadius: 8,
            outline: '2px solid var(--accent)',
            boxShadow: '0 0 0 9999px rgba(0,0,0,0.45)',
            transition:
              'top 200ms ease, left 200ms ease, width 200ms ease, height 200ms ease',
          }}
        />
      ) : (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-black/40" />
      )}

      {/* Tooltip card. pointer-events-auto so its buttons work even though
          the rest of the overlay is click-through. */}
      {tooltipPosition ? (
        <div
          ref={cardRef}
          className="pointer-events-auto absolute rounded-lg border border-[color:var(--border-2)] bg-[color:var(--surface-1)] p-4 shadow-2xl"
          style={{
            top: tooltipPosition.top,
            left: tooltipPosition.left,
            width: tooltipPosition.width,
            maxWidth: 'calc(100vw - 2rem)',
            transition: 'top 200ms ease, left 200ms ease',
          }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-[color:var(--text-3)]">
              {tChrome('step', { current: clampedIndex + 1, total: steps.length })}
            </div>
            <button
              type="button"
              onClick={dismiss}
              aria-label={tChrome('skipAria')}
              className="-m-1 rounded p-1 text-[color:var(--text-3)] hover:bg-[color:var(--surface-2)] hover:text-[color:var(--text-1)]"
              data-testid="tour-engine-skip"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <h2
            id="tour-engine-title"
            className="mt-1 font-display text-base font-semibold text-[color:var(--text-1)]"
          >
            {t(step.titleKey)}
          </h2>
          <p className="mt-1.5 text-sm leading-snug text-[color:var(--text-2)]">
            {t(step.bodyKey)}
          </p>
          <div className="mt-4 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={dismiss}
              className="text-xs font-medium text-[color:var(--text-3)] underline-offset-4 hover:text-[color:var(--text-2)] hover:underline max-lg:inline-flex max-lg:h-11 max-lg:items-center"
              data-testid="tour-engine-skip-link"
            >
              {tChrome('skip')}
            </button>
            <div className="flex items-center gap-1.5">
              {clampedIndex > 0 ? (
                <button
                  type="button"
                  onClick={goBack}
                  className="inline-flex items-center gap-1 rounded-md border border-[color:var(--border-2)] px-2.5 py-1.5 text-xs font-medium text-[color:var(--text-2)] hover:border-[color:var(--accent)] hover:text-[color:var(--text-1)] max-lg:h-11 max-lg:px-4"
                  data-testid="tour-engine-prev"
                >
                  <ArrowLeft className="h-3 w-3" />
                  {tChrome('back')}
                </button>
              ) : null}
              {isLast ? (
                <button
                  ref={primaryButtonRef}
                  type="button"
                  onClick={() => {
                    // Read BEFORE complete() clears activeTourId, since the
                    // milestone must only fire for a genuine finish of the
                    // nav walkthrough (not the designer/composition/video-
                    // wall sub-tours or the guided-build tour).
                    const finishedNav = tour.id === 'nav';
                    complete();
                    if (finishedNav) onNavTourFinished();
                  }}
                  className="inline-flex items-center gap-1 rounded-md bg-[color:var(--accent)] px-3 py-1.5 text-xs font-semibold text-[color:var(--accent-on)] hover:bg-[color:var(--accent-hover,var(--accent))] max-lg:h-11 max-lg:px-4"
                  data-testid="tour-engine-finish"
                >
                  {tChrome('finish')}
                </button>
              ) : (
                <button
                  ref={primaryButtonRef}
                  type="button"
                  onClick={() => advance(steps.length)}
                  className="inline-flex items-center gap-1 rounded-md bg-[color:var(--accent)] px-3 py-1.5 text-xs font-semibold text-[color:var(--accent-on)] hover:bg-[color:var(--accent-hover,var(--accent))] max-lg:h-11 max-lg:px-4"
                  data-testid="tour-engine-next"
                >
                  {tChrome('next')}
                  <ArrowRight className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
