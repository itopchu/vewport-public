/**
 * Per-page `<head>` alternates — a self-referential canonical plus the full
 * hreflang `languages` set for a given locale + path.
 *
 * WHY THIS EXISTS: Next.js App Router REPLACES (it does not deep-merge) the
 * `alternates` object across the layout→page boundary. The deepest segment that
 * defines `alternates` wins wholesale. So:
 *   - a page that sets `alternates: { canonical }` silently DROPS the layout's
 *     hreflang `languages` from its <head>; and
 *   - a page that sets NO `alternates` inherits the locale-HOME canonical,
 *     telling Google every page is a duplicate of the homepage.
 * Every page metadata factory must therefore set its OWN complete alternates
 * via this helper — never a bare `{ canonical }`.
 *
 * @param locale the locale this page renders in
 * @param path   the locale-relative path: '' or '/' for the home, otherwise a
 *               leading-slash path like '/pricing' or '/compare/yodeck'
 */
import type { Metadata } from 'next';
import { siteConfig } from '@/lib/site-config';
import { DEFAULT_LOCALE, LOCALES, type Locale } from '@/lib/i18n/config';

/**
 * Paths whose BODY does not actually render in every locale the site ships.
 *
 * hreflang is a factual claim: "a version of this page exists in language X".
 * `/pricing` routes only `locale` into Header/Footer/CtaBand — `PricingHero`,
 * `PricingTiers`, `LimitsRail`, `ComparisonMatrix`, `CustomBuilder` and
 * `PricingFaq` are hardcoded English — so advertising ten language versions was
 * false. Until those components are localized, the entry below tells the whole
 * SEO layer the truth; deleting the entry is how a path graduates back to the
 * full set.
 *
 * Keys are locale-relative paths exactly as passed to `pageAlternates` (the
 * home page normalizes to '/').
 */
const RENDERED_LOCALES: Readonly<Record<string, readonly Locale[]>> = {
  '/pricing': ['en'],
};

/**
 * The locales a given locale-relative path genuinely renders content in.
 * Defaults to every shipped locale.
 */
export function localesRenderedFor(path: string): readonly Locale[] {
  const key = path === '' || path === '/' ? '/' : path;
  return RENDERED_LOCALES[key] ?? LOCALES;
}

export function pageAlternates(
  locale: Locale,
  path: string,
): NonNullable<Metadata['alternates']> {
  const suffix = path === '' || path === '/' ? '' : path;
  const rendered = localesRenderedFor(path);

  const languages: Record<string, string> = {};
  for (const l of rendered) {
    languages[l] = `${siteConfig.url}/${l}${suffix}`;
  }
  // x-default points crawlers at the English entry for this exact path — or,
  // for a path English does not cover, at the first locale that does.
  const fallback: Locale = rendered.includes(DEFAULT_LOCALE)
    ? DEFAULT_LOCALE
    : (rendered[0] ?? DEFAULT_LOCALE);
  languages['x-default'] = `${siteConfig.url}/${fallback}${suffix}`;

  // A locale that only ships the shared chrome in its own language is a
  // duplicate of the rendered version, not a language alternate — so it
  // canonicalizes to the rendered URL instead of claiming to be its own page.
  const canonicalLocale: Locale = rendered.includes(locale) ? locale : fallback;
  return {
    canonical: `${siteConfig.url}/${canonicalLocale}${suffix}`,
    languages,
  };
}
