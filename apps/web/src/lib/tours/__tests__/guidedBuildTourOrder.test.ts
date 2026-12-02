import { describe, expect, it, vi } from 'vitest';

// The guided-build tour module transitively imports the sidebar component (to
// read the authoritative `NAV_TOUR_IDS` order), which pulls in next-intl /
// next routing / next/link. Stub those leaf modules so this pure-logic test
// loads without a React/i18n runtime — the constants under test are plain
// array derivations and never touch these at module scope.
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string): string => key,
}));
vi.mock('next/navigation', () => ({
  usePathname: (): string | null => null,
  useRouter: () => ({ push: (): void => undefined }),
}));
vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>): unknown => props,
}));

// eslint-disable-next-line import/first
import { NAV_TOUR_IDS } from '@/components/layout/sidebar';
// eslint-disable-next-line import/first
import {
  GUIDED_BUILD_TOUR,
  isGuidedBuildTourOrderValid,
} from '../guidedBuildTour';
// eslint-disable-next-line import/first
import type { TourBehaviourContext } from '../types';

/** A zero-count context, overridable per assertion. */
function ctx(over: Partial<TourBehaviourContext>): TourBehaviourContext {
  return {
    pathname: '/dashboard',
    designCount: 0,
    playlistCount: 0,
    screenCount: 0,
    compositionCount: 0,
    mediaCount: 0,
    ...over,
  };
}

/**
 * Guards the guided BUILD tour: it coaches a new owner through creating their
 * first content (Upload → Design → Composition → Playlist → Screen). Like the
 * nav tour it must walk the sidebar rail strictly top-to-bottom, and each step
 * must auto-advance off the matching count predicate (the engine fires on the
 * false→true edge).
 */
describe('GUIDED_BUILD_TOUR ordering', () => {
  it('has the expected build sequence', () => {
    expect(GUIDED_BUILD_TOUR.id).toBe('guided-build');
    expect(GUIDED_BUILD_TOUR.allowNavigation).toBe(true);
    expect(GUIDED_BUILD_TOUR.steps.map((s) => s.id)).toEqual([
      'upload-media',
      'create-design',
      'build-composition',
      'order-playlist',
      'pair-screen',
    ]);
  });

  it('every step target is a sidebar nav id', () => {
    for (const step of GUIDED_BUILD_TOUR.steps) {
      expect(NAV_TOUR_IDS).toContain(step.target);
    }
  });

  it('step targets are a strict top-to-bottom subsequence of the sidebar order', () => {
    let cursor = -1;
    for (const step of GUIDED_BUILD_TOUR.steps) {
      const idx = NAV_TOUR_IDS.indexOf(step.target);
      expect(idx).toBeGreaterThan(cursor);
      cursor = idx;
    }
  });

  it('the exported order-validity helper agrees', () => {
    expect(isGuidedBuildTourOrderValid()).toBe(true);
  });

  it('marks every step with sidebarTarget so the engine reveals the mobile drawer', () => {
    for (const step of GUIDED_BUILD_TOUR.steps) {
      expect(step.sidebarTarget).toBe(true);
    }
  });
});

describe('GUIDED_BUILD_TOUR behaviour predicates', () => {
  /** Resolve a step's `isComplete` by id, asserting both exist (test-only). */
  function predicate(id: string): (c: TourBehaviourContext) => boolean {
    const step = GUIDED_BUILD_TOUR.steps.find((s) => s.id === id);
    if (!step?.isComplete) {
      throw new Error(`guided-build step "${id}" has no isComplete predicate`);
    }
    return step.isComplete;
  }

  it('upload-media advances once a media asset exists', () => {
    const fn = predicate('upload-media');
    expect(fn(ctx({ mediaCount: 0 }))).toBe(false);
    expect(fn(ctx({ mediaCount: 1 }))).toBe(true);
  });

  it('create-design advances once a design exists', () => {
    const fn = predicate('create-design');
    expect(fn(ctx({ designCount: 0 }))).toBe(false);
    expect(fn(ctx({ designCount: 2 }))).toBe(true);
  });

  it('build-composition advances once a composition exists', () => {
    const fn = predicate('build-composition');
    expect(fn(ctx({ compositionCount: 0 }))).toBe(false);
    expect(fn(ctx({ compositionCount: 1 }))).toBe(true);
  });

  it('order-playlist advances once a playlist exists', () => {
    const fn = predicate('order-playlist');
    expect(fn(ctx({ playlistCount: 0 }))).toBe(false);
    expect(fn(ctx({ playlistCount: 1 }))).toBe(true);
  });

  it('pair-screen advances once a screen exists', () => {
    const fn = predicate('pair-screen');
    expect(fn(ctx({ screenCount: 0 }))).toBe(false);
    expect(fn(ctx({ screenCount: 1 }))).toBe(true);
  });

  it('does NOT advance merely by visiting the route (must DO the action)', () => {
    // Unlike the nav GRAND TOUR, a guided-build step is satisfied by the
    // count, not the pathname — the owner has to actually create the entity.
    expect(predicate('upload-media')(ctx({ pathname: '/media' }))).toBe(false);
    expect(predicate('create-design')(ctx({ pathname: '/designs' }))).toBe(false);
  });
});
