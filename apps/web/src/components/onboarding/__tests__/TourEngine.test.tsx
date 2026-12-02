import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';
import type { TourBehaviourContext, TourDefinition } from '@/lib/tours';

// -----------------------------------------------------------------------------
// next-intl — echo the key so assertions don't depend on un-added messages.
// -----------------------------------------------------------------------------
vi.mock('next-intl', () => ({
  useTranslations:
    (ns?: string) =>
    (key: string, vars?: Record<string, unknown>): string =>
      vars ? `${ns ?? ''}.${key}:${JSON.stringify(vars)}` : `${ns ?? ''}.${key}`,
}));

// -----------------------------------------------------------------------------
// next/navigation — control pathname + capture router.push.
// -----------------------------------------------------------------------------
const pathnameMock = vi.fn<(...args: []) => string | null>(() => '/dashboard');
const routerPush = vi.fn<(...args: [string]) => void>();
vi.mock('next/navigation', () => ({
  usePathname: (): string | null => pathnameMock(),
  useRouter: (): { push: (url: string) => void } => ({ push: routerPush }),
}));

// -----------------------------------------------------------------------------
// Behaviour context — overridable per test.
// -----------------------------------------------------------------------------
let behaviorCtx: TourBehaviourContext;
vi.mock('@/hooks/useTourBehaviorContext', () => ({
  useTourBehaviorContext: (): TourBehaviourContext => behaviorCtx,
}));

// -----------------------------------------------------------------------------
// A tiny 3-step test tour. Step 0 completes when pathname === '/designs'.
// -----------------------------------------------------------------------------
const TEST_TOUR: TourDefinition = {
  id: 'nav',
  namespace: 'onboarding.nav',
  allowNavigation: true,
  steps: [
    {
      id: 'a',
      target: 'a',
      titleKey: 'steps.a.title',
      bodyKey: 'steps.a.body',
      routeHint: '/designs',
      // Completion == arriving on the routeHint — exactly where the engine
      // sends the user on entry. This must NOT auto-advance (regression guard
      // for the runaway-cascade / Back-bounce bug).
      isComplete: (ctx) => ctx.pathname === '/designs',
    },
    {
      id: 'b',
      target: 'b',
      titleKey: 'steps.b.title',
      bodyKey: 'steps.b.body',
      // Action-based completion independent of route → a genuine false→true
      // edge auto-advances.
      isComplete: (ctx) => ctx.designCount > 0,
    },
    { id: 'c', target: 'c', titleKey: 'steps.c.title', bodyKey: 'steps.c.body' },
  ],
};
vi.mock('@/lib/tours', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tours')>('@/lib/tours');
  return { ...actual, getTour: (): TourDefinition => TEST_TOUR };
});

// -----------------------------------------------------------------------------
// uiStore mock — minimal state machine driving the engine.
// -----------------------------------------------------------------------------
interface MockUIState {
  activeTourId: 'nav' | 'designer' | null;
  tourStepIndex: number;
  advanceTour: (n: number) => void;
  goBackTour: () => void;
  completeTour: () => void;
  dismissTour: () => void;
  setMobileDrawerOpen: (open: boolean) => void;
  // Peak-end milestones (Phase 5, ADR 192) — the outer <TourEngine> reads
  // both unconditionally on every render to drive the "tour completed"
  // celebration.
  isMilestoneSeen: (id: string) => boolean;
  markMilestoneSeen: (id: string) => void;
}
const mockState: MockUIState = {
  activeTourId: 'nav',
  tourStepIndex: 0,
  advanceTour: vi.fn(),
  goBackTour: vi.fn(),
  completeTour: vi.fn(),
  dismissTour: vi.fn(),
  setMobileDrawerOpen: vi.fn(),
  isMilestoneSeen: vi.fn(() => false),
  markMilestoneSeen: vi.fn(),
};
vi.mock('@/stores/uiStore', () => ({
  useUIStore: <T,>(selector: (s: MockUIState) => T): T => selector(mockState),
}));

// eslint-disable-next-line import/first
import { TourEngine } from '../TourEngine';

function baseCtx(overrides?: Partial<TourBehaviourContext>): TourBehaviourContext {
  return {
    pathname: '/dashboard',
    designCount: 0,
    playlistCount: 0,
    screenCount: 0,
    compositionCount: 0,
    mediaCount: 0,
    designer: { elementCount: 0, hasSelection: false },
    ...overrides,
  };
}

function mountTargets(): void {
  for (const id of ['a', 'b', 'c']) {
    const el = document.createElement('div');
    el.setAttribute('data-tour-id', id);
    el.style.width = '120px';
    el.style.height = '40px';
    document.body.appendChild(el);
  }
}

beforeEach(() => {
  pathnameMock.mockReturnValue('/dashboard');
  routerPush.mockReset();
  behaviorCtx = baseCtx();
  mockState.activeTourId = 'nav';
  mockState.tourStepIndex = 0;
  mockState.advanceTour = vi.fn();
  mockState.goBackTour = vi.fn();
  mockState.completeTour = vi.fn();
  mockState.dismissTour = vi.fn();
  mockState.setMobileDrawerOpen = vi.fn();
  mockState.isMilestoneSeen = vi.fn(() => false);
  mockState.markMilestoneSeen = vi.fn();
  mountTargets();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('TourEngine', () => {
  it('renders nothing when no tour is active', () => {
    mockState.activeTourId = null;
    render(<TourEngine />);
    expect(screen.queryByTestId('tour-engine')).toBeNull();
  });

  it('renders the active tour with the step counter and first step', () => {
    render(<TourEngine />);
    expect(screen.getByTestId('tour-engine')).toBeTruthy();
    // Step chrome uses the onboarding namespace + vars.
    expect(
      screen.getByText('onboarding.step:{"current":1,"total":3}'),
    ).toBeTruthy();
    expect(screen.getByText('onboarding.nav.steps.a.title')).toBeTruthy();
  });

  it('is NON-MODAL — the overlay root is pointer-events-none (does not trap)', () => {
    render(<TourEngine />);
    const root = screen.getByTestId('tour-engine');
    expect(root.getAttribute('aria-modal')).toBe('false');
    expect(root.className).toContain('pointer-events-none');
  });

  // ---- BEHAVIOUR-DRIVEN ADVANCE --------------------------------------------
  it('AUTO-ADVANCES on a genuine false→true edge (user performs the step action)', () => {
    // Step 'b' completes when designCount > 0. It has no routeHint, so it
    // settles immediately with an incomplete baseline; performing the action
    // (a design appears) is the rising edge that advances.
    mockState.tourStepIndex = 1;
    behaviorCtx = baseCtx({ designCount: 0 });
    const { rerender } = render(<TourEngine />);
    expect(mockState.advanceTour).not.toHaveBeenCalled();
    behaviorCtx = baseCtx({ designCount: 1 });
    rerender(<TourEngine />);
    expect(mockState.advanceTour).toHaveBeenCalledWith(3);
  });

  it('does NOT auto-advance a step already complete on entry (engine navigated here)', () => {
    // Step 'a' completes simply by being on its routeHint — exactly where the
    // engine sends the user. It must wait for Next, never self-advance. This
    // is the regression guard for the "tour flows in without waiting" and
    // "Back bounces forward" bugs.
    pathnameMock.mockReturnValue('/designs');
    behaviorCtx = baseCtx({ pathname: '/designs' });
    render(<TourEngine />);
    expect(mockState.advanceTour).not.toHaveBeenCalled();
  });

  it('does NOT auto-advance while the predicate is unmet', () => {
    behaviorCtx = baseCtx({ pathname: '/dashboard' });
    render(<TourEngine />);
    expect(mockState.advanceTour).not.toHaveBeenCalled();
  });

  it('does NOT auto-complete on the last step even when satisfied (non-forcing)', () => {
    mockState.tourStepIndex = 2; // last step (no predicate, but assert no complete)
    behaviorCtx = baseCtx({ pathname: '/designs' });
    render(<TourEngine />);
    expect(mockState.completeTour).not.toHaveBeenCalled();
  });

  // ---- MANUAL CONTROLS (fallback) ------------------------------------------
  it('Next button advances; Back appears after step 0', () => {
    mockState.tourStepIndex = 1;
    render(<TourEngine />);
    fireEvent.click(screen.getByTestId('tour-engine-next'));
    expect(mockState.advanceTour).toHaveBeenCalledWith(3);
    expect(screen.getByTestId('tour-engine-prev')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tour-engine-prev'));
    expect(mockState.goBackTour).toHaveBeenCalledOnce();
  });

  it('the last step shows Finish, which completes the tour', () => {
    mockState.tourStepIndex = 2;
    render(<TourEngine />);
    expect(screen.queryByTestId('tour-engine-next')).toBeNull();
    fireEvent.click(screen.getByTestId('tour-engine-finish'));
    expect(mockState.completeTour).toHaveBeenCalledOnce();
  });

  // ---- DISMISS -------------------------------------------------------------
  it('Skip + Esc dismiss the tour (stays dismissed)', () => {
    render(<TourEngine />);
    fireEvent.click(screen.getByTestId('tour-engine-skip'));
    expect(mockState.dismissTour).toHaveBeenCalledOnce();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(mockState.dismissTour).toHaveBeenCalledTimes(2);
  });

  // ---- NAVIGATION ----------------------------------------------------------
  it('pushes the step routeHint when the user is elsewhere', () => {
    pathnameMock.mockReturnValue('/screens');
    render(<TourEngine />);
    expect(routerPush).toHaveBeenCalledWith('/designs');
  });

  it('does NOT push when already on the hinted route', () => {
    pathnameMock.mockReturnValue('/designs');
    render(<TourEngine />);
    expect(routerPush).not.toHaveBeenCalled();
  });

  // ---- TOOLTIP PLACEMENT ----------------------------------------------------
  it('centers the tooltip over a huge anchor instead of a side slot (no leftward jump)', () => {
    // A canvas-sized anchor (wider than half the viewport) used to take the
    // fitsLeft slot, parking the bubble over the PREVIOUS panel and making a
    // left→right step order visually jump backwards.
    window.innerWidth = 1920;
    window.innerHeight = 1080;
    const anchor = document.querySelector('[data-tour-id="a"]') as HTMLElement;
    anchor.getBoundingClientRect = () =>
      ({
        left: 500,
        top: 60,
        width: 1400,
        height: 900,
        right: 1900,
        bottom: 960,
        x: 500,
        y: 60,
        toJSON: () => ({}),
      }) as DOMRect;

    pathnameMock.mockReturnValue('/designs');
    render(<TourEngine />);

    const card = screen
      .getByTestId('tour-engine')
      .querySelector('[class*="pointer-events-auto"]') as HTMLElement;
    expect(card).toBeTruthy();
    // Centered over the anchor: 500 + 1400/2 - 320/2 = 1040. The old fitsLeft
    // slot would have produced 500 - 12 - 320 = 168.
    expect(card.style.left).toBe('1040px');
  });
});
