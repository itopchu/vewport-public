import { describe, expect, it, vi } from 'vitest';

// The nav tour module transitively imports the sidebar component (to read the
// authoritative `NAV_TOUR_IDS` order), which pulls in next-intl / next routing
// / next/link. Stub those leaf modules so this pure-logic test loads without a
// React/i18n runtime — the constants under test (NAV_GROUPS → NAV_TOUR_IDS) are
// plain array derivations and never touch these at module scope.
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
import { NAV_TOUR, isNavTourOrderValid } from '../navTour';

/**
 * Guards the onboarding nav tour against the "spotlight jumps up then back
 * down" bug. The sidebar places playlists ABOVE video-walls, so the tour
 * must too. The tour must walk the sidebar rail strictly top-to-bottom.
 */
describe('NAV_TOUR ordering', () => {
  it('every step target is a sidebar nav id', () => {
    for (const step of NAV_TOUR.steps) {
      expect(NAV_TOUR_IDS).toContain(step.target);
    }
  });

  it('step targets are a strict top-to-bottom subsequence of the sidebar order', () => {
    // Independent re-derivation of the subsequence check (don't trust the
    // helper alone): walk NAV_TOUR_IDS once, requiring each target at/after
    // the running cursor.
    let cursor = -1;
    for (const step of NAV_TOUR.steps) {
      const idx = NAV_TOUR_IDS.indexOf(step.target);
      expect(idx).toBeGreaterThan(cursor);
      cursor = idx;
    }
  });

  it('visits playlists BEFORE video-walls (sidebar places it above)', () => {
    const targets = NAV_TOUR.steps.map((s) => s.target);
    const pl = targets.indexOf('playlists');
    const vw = targets.indexOf('video-walls');
    expect(pl).toBeGreaterThanOrEqual(0);
    expect(vw).toBeGreaterThanOrEqual(0);
    expect(pl).toBeLessThan(vw);
    // And the sidebar genuinely orders them this way (guards the premise).
    expect(NAV_TOUR_IDS.indexOf('playlists')).toBeLessThan(
      NAV_TOUR_IDS.indexOf('video-walls'),
    );
  });

  it('the exported order-validity helper agrees', () => {
    expect(isNavTourOrderValid()).toBe(true);
  });

  it('marks every sidebar-anchored step with sidebarTarget so the engine reveals the mobile drawer', () => {
    for (const step of NAV_TOUR.steps) {
      expect(step.sidebarTarget).toBe(true);
    }
  });
});
