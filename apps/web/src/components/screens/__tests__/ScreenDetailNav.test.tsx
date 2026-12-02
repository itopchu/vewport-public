import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ScreenOrientation, ScreenStatus, type Screen } from '@vewport/shared-types';

/**
 * The unified screen-detail rail — Overview | General | Display | Advanced.
 *
 * Two traps are pinned here, both of which fail SILENTLY (no error, just a rail
 * that highlights the wrong thing or nothing at all):
 *
 *  1. TWO index routes now share one list. Overview is the subtree index and
 *     General is the settings-subtree index, so a prefix test on either lights
 *     it across its siblings — and because they are siblings in the SAME rail,
 *     the symptom is two simultaneously-current items. Every case below asserts
 *     the FULL active set, not just the expected winner, so that shows up.
 *  2. Active state is derived from the sub-path BELOW the identifier segment,
 *     never from href equality — the href carries `screen.slug` while the
 *     pathname may carry a UUID (a screen resolves by either identifier) or a
 *     stale slug right after a rename.
 */

const CATALOG: Record<string, string> = {
  'screens.detail.tabs.ariaLabel': 'Screen sections',
  'screens.detail.tabs.overview': 'Overview',
  'screens.detail.settings.nav.general': 'General',
  'screens.detail.settings.nav.display': 'Display',
  'screens.detail.settings.nav.advanced': 'Advanced',
};

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => {
    const t = (key: string): string => CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`;
    t.rich = (key: string): string => t(key);
    return t;
  },
  useLocale: (): string => 'en',
}));

const h = vi.hoisted(() => ({ pathname: '/screens/lobby-a7k3' }));

vi.mock('next/navigation', () => ({
  usePathname: () => h.pathname,
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: React.PropsWithChildren<{ href: string }>): JSX.Element => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import * as React from 'react';
import { ScreenDetailNav } from '../ScreenDetailNav';

function screenFixture(overrides: Partial<Screen> = {}): Screen {
  return {
    id: '6f1e0c2a-0000-4000-8000-000000000001',
    organizationId: 'org-uuid-1',
    name: 'Lobby Screen',
    slug: 'lobby-a7k3',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    status: ScreenStatus.ONLINE,
    enabled: true,
    isSample: false,
    locked: true,
    lastSeenAt: '2026-07-05T12:00:00.000Z',
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: null,
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-04-20T12:00:00.000Z',
    updatedAt: '2026-04-24T09:58:00.000Z',
    ...overrides,
  };
}

/**
 * Every testid suffix carrying `aria-current="page"`. Returning the whole set
 * (not the first match) is the point: an index route wrongly prefix-matched
 * shows up as a second entry here, which a "is X current?" assertion misses.
 */
function currentItems(view: ReturnType<typeof render>): string[] {
  return view
    .getAllByRole('link')
    .filter((el) => el.getAttribute('aria-current') === 'page')
    .map((el) => el.getAttribute('data-testid') ?? '');
}

describe('ScreenDetailNav', () => {
  beforeEach(() => {
    h.pathname = '/screens/lobby-a7k3';
  });

  afterEach(() => {
    cleanup();
  });

  it('renders all four sections in one rail', () => {
    const view = render(<ScreenDetailNav screen={screenFixture()} />);

    expect(view.getAllByRole('link')).toHaveLength(4);
    for (const id of ['overview', 'general', 'display', 'advanced']) {
      expect(view.getByTestId(`screen-detail-nav-${id}`)).toBeTruthy();
    }
  });

  it('marks ONLY Overview current on the detail index', () => {
    const view = render(<ScreenDetailNav screen={screenFixture()} />);
    expect(currentItems(view)).toEqual(['screen-detail-nav-overview']);
  });

  it('marks ONLY General current on the settings index (double index-route trap)', () => {
    // The one case that catches both index bugs at once: a prefix test on
    // Overview lights it here too, and a prefix test on General lights it on
    // the two routes below.
    h.pathname = '/screens/lobby-a7k3/settings';
    const view = render(<ScreenDetailNav screen={screenFixture()} />);
    expect(currentItems(view)).toEqual(['screen-detail-nav-general']);
  });

  it('marks ONLY Display current on /settings/display', () => {
    h.pathname = '/screens/lobby-a7k3/settings/display';
    const view = render(<ScreenDetailNav screen={screenFixture()} />);
    expect(currentItems(view)).toEqual(['screen-detail-nav-display']);
  });

  it('marks ONLY Advanced current on /settings/advanced', () => {
    h.pathname = '/screens/lobby-a7k3/settings/advanced';
    const view = render(<ScreenDetailNav screen={screenFixture()} />);
    expect(currentItems(view)).toEqual(['screen-detail-nav-advanced']);
  });

  it('still resolves the active item when the URL holds a UUID, and builds every href from the SLUG', () => {
    // A screen is reachable by UUID as well as by slug. Href-equality matching
    // would compare '/screens/lobby-a7k3/settings/display' against a UUID path
    // and light up nothing at all.
    h.pathname = '/screens/6f1e0c2a-0000-4000-8000-000000000001/settings/display';
    const view = render(<ScreenDetailNav screen={screenFixture()} />);

    expect(currentItems(view)).toEqual(['screen-detail-nav-display']);

    // Hrefs come from `screen.slug`, never `useParams().id` — post-rename the
    // route param still holds the OLD slug and a param-built link would 404.
    const href = (id: string): string | null =>
      view.getByTestId(`screen-detail-nav-${id}`).getAttribute('href');
    expect(href('overview')).toBe('/screens/lobby-a7k3');
    expect(href('general')).toBe('/screens/lobby-a7k3/settings');
    expect(href('display')).toBe('/screens/lobby-a7k3/settings/display');
    expect(href('advanced')).toBe('/screens/lobby-a7k3/settings/advanced');
  });

  it('lights nothing on a pathname outside the screen subtree', () => {
    // `screenRouteSubPath` returns null here; every entry must read that as
    // "not me" rather than coercing it into a match.
    h.pathname = '/media';
    const view = render(<ScreenDetailNav screen={screenFixture()} />);
    expect(currentItems(view)).toEqual([]);
  });
});
