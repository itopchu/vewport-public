import { describe, expect, it } from 'vitest';
import { buildCrumbs } from '../topbar';

/**
 * The breadcrumb trail as pure logic over the pathname.
 *
 * The screen-detail cases are the ones with teeth: `settings` is in
 * `NAV_SEGMENT_KEYS`, so before the fix it resolved to `nav.settings`
 * ("Settings") wherever it appeared — including inside `/screens/<id>/`, where
 * the merged rail presents Overview / General / Display / Advanced as four
 * peers and names that exact page "General". The trail and the rail were
 * printing two different names for one page, at the same time, on the same
 * screen.
 */
const SCREEN = '/screens/lobby-screen-a7k3';

describe('buildCrumbs — screen-detail subtree', () => {
  it('names the settings INDEX what the rail names it: General', () => {
    const crumbs = buildCrumbs(`${SCREEN}/settings`);

    expect(crumbs.map((c) => c.labelKey)).toEqual([
      'nav.screens',
      undefined,
      'screens.detail.settings.nav.general',
    ]);
    // The identifier crumb carries no key — the layout stamps the screen's real
    // name onto it via the crumb-override store.
    expect(crumbs[1]?.href).toBe(SCREEN);
  });

  it('drops the settings crumb on a LEAF section, which is a rail peer not a child', () => {
    // "Screens › Lobby A › Settings › Display" would imply Display nests under
    // the page the rail calls General. It does not — they are siblings.
    const crumbs = buildCrumbs(`${SCREEN}/settings/display`);

    expect(crumbs.map((c) => c.labelKey)).toEqual([
      'nav.screens',
      undefined,
      undefined,
    ]);
    expect(crumbs.map((c) => c.labelLiteral)).toEqual([
      undefined,
      'Lobby Screen A7k3',
      'Display',
    ]);
    // Href still accumulates through the dropped segment, or the leaf crumb
    // would point at a route that does not exist.
    expect(crumbs[2]?.href).toBe(`${SCREEN}/settings/display`);
  });

  it('does the same when the URL carries a UUID instead of a slug', () => {
    const uuid = '3f2b7c1e-0a44-4f8e-9d21-8c5b6a0e11ff';
    const crumbs = buildCrumbs(`/screens/${uuid}/settings/advanced`);

    expect(crumbs).toHaveLength(3);
    expect(crumbs[1]?.labelKey).toBe('topbar.singular.screens');
    expect(crumbs[2]?.labelLiteral).toBe('Advanced');
  });

  it('leaves the detail index alone', () => {
    const crumbs = buildCrumbs(SCREEN);

    expect(crumbs).toHaveLength(2);
    expect(crumbs[0]?.labelKey).toBe('nav.screens');
  });
});

describe('buildCrumbs — the org settings tree is untouched', () => {
  it('keeps "Settings" at the top level, where it IS a destination', () => {
    // The screen-detail rule is anchored at segment index 2 for exactly this
    // reason: `/settings` is a real area with its own rail and its own name.
    const crumbs = buildCrumbs('/settings/branding');

    expect(crumbs.map((c) => c.labelKey)).toEqual(['nav.settings', undefined]);
    expect(crumbs[1]?.labelLiteral).toBe('Branding');
  });

  it('does not fire for a `settings` segment under some other resource', () => {
    const crumbs = buildCrumbs('/playlists/morning-loop/settings');

    expect(crumbs[2]?.labelKey).toBe('nav.settings');
  });

  it('returns nothing for an empty path', () => {
    expect(buildCrumbs(null)).toEqual([]);
    expect(buildCrumbs('/')).toEqual([]);
  });
});
