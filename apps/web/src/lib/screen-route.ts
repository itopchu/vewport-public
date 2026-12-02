import type { Screen } from '@vewport/shared-types';

/**
 * Single source for screen-detail URL construction. Every href in the screen
 * detail subtree is built here so the shape of `/screens/<id>/…` is stated
 * once — the slug-rename rewrite below depends on that shape, and a
 * hand-written `/screens/${slug}` elsewhere would silently drift from it.
 *
 * Hrefs take the `Screen`, never `useParams().id`: after a rename the route
 * param still holds the OLD slug (see `rewriteScreenSlugInUrl` — Next.js does
 * not re-render on `replaceState`), so a param-built href would point at a
 * dead URL and the detail query would 404.
 */
export function screenDetailHref(screen: Screen): string {
  return `/screens/${screen.slug}`;
}

/** Settings index (`General`) when `section` is omitted, else the sub-page. */
export function screenSettingsHref(
  screen: Screen,
  section?: 'display' | 'advanced',
): string {
  return section
    ? `/screens/${screen.slug}/settings/${section}`
    : `/screens/${screen.slug}/settings`;
}

/**
 * The route below the screen identifier segment: `''` for the detail index,
 * `'/settings'`, `'/settings/display'`, … ; `null` when `pathname` is not a
 * screen route at all.
 *
 * Nav active-state matches on THIS, not on href equality. The href carries
 * `screen.slug` while `pathname` may carry a UUID (a screen is reachable by
 * either identifier) or a stale slug (post-rename), so comparing the two
 * would match nothing and light up no nav item at all — silently.
 */
export function screenRouteSubPath(pathname: string | null): string | null {
  if (!pathname) return null;
  const m = /^\/screens\/[^/]+(\/.*)?$/.exec(pathname);
  return m ? (m[1] ?? '') : null;
}

/**
 * Rewrite ONLY the screen identifier segment of the current URL after a slug
 * rename, preserving whatever sub-route the operator is on. History API (not
 * router.replace) so Next.js doesn't remount the dynamic segment — scroll
 * position and in-flight form state survive, exactly as before the split.
 *
 * The sub-path MUST be preserved: renaming happens on
 * `/screens/<slug>/settings/advanced`, and a bare `/screens/<new>` rewrite
 * would leave the address bar claiming Overview while the UI still shows
 * Advanced — a reload then lands the operator on the wrong page.
 *
 * No `encodeURIComponent`: the slug zod schema constrains the value to
 * `[a-z0-9-]`, matching the existing no-encode contract in `screens-api.ts`.
 *
 * Known limitation (unchanged from the pre-split code): the regex assumes an
 * unprefixed `/screens/…` path. Dashboard routes are not locale-prefixed
 * today. If a locale prefix is ever introduced, this helper and every href
 * above break together — which is precisely why they now share one module.
 */
export function rewriteScreenSlugInUrl(nextSlug: string): void {
  const { pathname, search, hash } = window.location;
  const rewritten = pathname.replace(/^\/screens\/[^/]+/, `/screens/${nextSlug}`);
  if (rewritten === pathname) return; // not on a screen-detail route; no-op
  window.history.replaceState(null, '', `${rewritten}${search}${hash}`);
}
