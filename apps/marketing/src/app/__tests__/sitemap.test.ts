import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import sitemap from '../sitemap';
import { localesRenderedFor } from '@/lib/seo/pageAlternates';

/**
 * Drift detector: when a new route ships under app/[locale]/, this
 * suite fails until the route is also added to sitemap.ts. The
 * comment in sitemap.ts spells out the rule ("Add a route to
 * PUBLIC_PATHS the same turn you add the page file"); this test
 * enforces it.
 *
 * If a page intentionally sets `robots: { index: false }`, list its
 * path here so the drift check skips it (and the second assertion
 * keeps it out of the sitemap). Currently empty — every public page
 * under app/[locale]/ is indexable.
 */
const KNOWN_NOINDEX_ROUTES = new Set<string>([]);

// Routes are now static per-locale folders (app/en, app/de, …) instead
// of a dynamic [locale] segment. The English folder is the canonical
// mirror of every route, so it is the one the drift check walks.
const APP_LOCALE_DIR = path.resolve(__dirname, '../en');

/**
 * Walk app/en/ for `page.tsx` files and produce the locale-relative
 * path each one represents:
 *   app/en/page.tsx                  -> "/"
 *   app/en/pricing/page.tsx          -> "/pricing"
 *   app/en/use-cases/retail/page.tsx -> "/use-cases/retail"
 *
 * Skips dynamic segments (folders with brackets in the name) and
 * the layout / not-found / opengraph-image files.
 */
function discoverRoutes(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      // Skip dynamic segments — they don't have a fixed sitemap URL.
      if (entry.startsWith('[') || entry.startsWith('(')) continue;
      out.push(...discoverRoutes(full, `${prefix}/${entry}`));
    } else if (entry === 'page.tsx' || entry === 'page.ts') {
      out.push(prefix === '' ? '/' : prefix);
    }
  }
  return out;
}

describe('sitemap', () => {
  const entries = sitemap();
  const sitemapPaths = new Set(
    entries.map((entry) => {
      // Strip the URL down to the locale-relative path.
      // entry.url looks like "http://localhost:4403/en/pricing".
      const u = new URL(entry.url);
      const segments = u.pathname.split('/').filter((s) => s.length > 0);
      // First segment is the locale; drop it.
      const after = segments.slice(1).join('/');
      return after === '' ? '/' : `/${after}`;
    }),
  );

  // These two assertions used to read "LOCALES × routes" / "hreflang for every
  // locale". That encoded the very claim T0-17 removed: /pricing is rendered in
  // English only, so listing it under ten locales was false. The honest
  // invariant is "one entry per locale the path actually RENDERS in", which is
  // what `localesRenderedFor` (lib/seo/pageAlternates.ts) reports — and it is
  // still a real drift detector, because a path that gains translations must
  // lose its RENDERED_LOCALES entry for these to keep passing.
  it('emits exactly one entry per (rendered locale × route)', () => {
    const expected = [...sitemapPaths].reduce(
      (sum, p) => sum + localesRenderedFor(p).length,
      0,
    );
    expect(entries).toHaveLength(expected);
  });

  it('every entry carries hreflang alternates for exactly its rendered locales', () => {
    for (const entry of entries) {
      const u = new URL(entry.url);
      const segments = u.pathname.split('/').filter((s) => s.length > 0);
      const after = segments.slice(1).join('/');
      const routePath = after === '' ? '/' : `/${after}`;

      const codes = Object.keys(entry.alternates?.languages ?? {});
      expect([...codes].sort()).toEqual([...localesRenderedFor(routePath)].sort());
    }
  });

  it('a path restricted to fewer locales is listed only in those locales', () => {
    // /pricing is the current instance: English body, localized chrome only.
    const pricingEntries = entries.filter((e) => new URL(e.url).pathname.endsWith('/pricing'));
    expect(pricingEntries.map((e) => new URL(e.url).pathname)).toEqual(['/en/pricing']);
  });

  it('hreflang URLs are well-formed and locale-prefixed', () => {
    for (const entry of entries) {
      const langs = entry.alternates?.languages ?? {};
      for (const [code, url] of Object.entries(langs)) {
        const parsed = new URL(url as string);
        const firstSegment = parsed.pathname.split('/').filter((s) => s)[0];
        expect(firstSegment).toBe(code);
      }
    }
  });

  it('priority values stay in the canonical 0–1 range', () => {
    for (const entry of entries) {
      if (entry.priority !== undefined) {
        expect(entry.priority).toBeGreaterThanOrEqual(0);
        expect(entry.priority).toBeLessThanOrEqual(1);
      }
    }
  });

  it('includes every page.tsx file under app/en/ (except known noindex routes)', () => {
    const discovered = discoverRoutes(APP_LOCALE_DIR);
    const expected = discovered.filter((p) => !KNOWN_NOINDEX_ROUTES.has(p));
    for (const route of expected) {
      expect(
        sitemapPaths.has(route),
        `Route "${route}" exists at app/en${route === '/' ? '' : route}/page.tsx ` +
          `but is not in apps/marketing/src/app/sitemap.ts. ` +
          `Either add it to PUBLIC_ROUTES, or add it to the test's ` +
          `KNOWN_NOINDEX_ROUTES allowlist (with the page metadata also ` +
          `setting robots: index: false).`,
      ).toBe(true);
    }
  });

  it('does not include any noindex route', () => {
    for (const noindex of KNOWN_NOINDEX_ROUTES) {
      expect(sitemapPaths.has(noindex)).toBe(false);
    }
  });
});
