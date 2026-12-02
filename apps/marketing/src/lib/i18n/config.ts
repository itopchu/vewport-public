/**
 * Marketing-site i18n config.
 *
 * Locales mirror the launch + expansion markets in the product roadmap:
 *   en — default, used for unknown Accept-Language
 *   nl — primary launch market (Netherlands; also serves BE-NL, LU-NL)
 *   de — Germany expansion
 *   fr — France expansion (also BE-FR, LU-FR)
 *
 * `defaultLocale` is what the middleware redirects to when a visitor
 * hits an unprefixed path and we cannot find a better match in the
 * Accept-Language header. URLs are always prefixed in the locale —
 * `/` 307-redirects to `/en` (or the matched locale).
 */

export const LOCALES = [
  'en',
  'nl',
  'de',
  'fr',
  'es',
  'it',
  'pt',
  'pl',
  'ru',
  'tr',
] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

export const LOCALE_LABELS: Record<Locale, { name: string; nativeName: string; flag: string }> = {
  en: { name: 'English', nativeName: 'English', flag: '🇬🇧' },
  nl: { name: 'Dutch', nativeName: 'Nederlands', flag: '🇳🇱' },
  de: { name: 'German', nativeName: 'Deutsch', flag: '🇩🇪' },
  fr: { name: 'French', nativeName: 'Français', flag: '🇫🇷' },
  es: { name: 'Spanish', nativeName: 'Español', flag: '🇪🇸' },
  it: { name: 'Italian', nativeName: 'Italiano', flag: '🇮🇹' },
  pt: { name: 'Portuguese', nativeName: 'Português', flag: '🇵🇹' },
  pl: { name: 'Polish', nativeName: 'Polski', flag: '🇵🇱' },
  ru: { name: 'Russian', nativeName: 'Русский', flag: '🇷🇺' },
  tr: { name: 'Turkish', nativeName: 'Türkçe', flag: '🇹🇷' },
};

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

/**
 * Pick the best Locale match for an Accept-Language header. We do not
 * pull in `negotiator` — the algorithm we need is small and the dep
 * weight is real for an edge-runtime middleware.
 *
 * Algorithm:
 *  1. Parse `lang;q=N` tokens, sort by quality desc.
 *  2. For each token try an exact match (`en`, `nl`), then a prefix
 *     match (`en-US` -> `en`).
 *  3. First hit wins; otherwise return DEFAULT_LOCALE.
 */
export function matchLocale(acceptLanguage: string | null): Locale {
  if (!acceptLanguage) return DEFAULT_LOCALE;
  const ranked = acceptLanguage
    .split(',')
    .map((part) => {
      const [tag, q] = part.trim().split(';q=');
      const quality = q ? Number.parseFloat(q) : 1;
      return {
        tag: (tag ?? '').toLowerCase(),
        quality: Number.isFinite(quality) ? quality : 1,
      };
    })
    .filter((entry) => entry.tag.length > 0)
    .sort((a, b) => b.quality - a.quality);
  for (const { tag } of ranked) {
    if (isLocale(tag)) return tag;
    const prefix = tag.split('-')[0] ?? '';
    if (isLocale(prefix)) return prefix;
  }
  return DEFAULT_LOCALE;
}

/**
 * Build a locale-prefixed href. Use this for every internal `<Link>`
 * target on the marketing site so users stay on the same locale when
 * they navigate.
 *
 *   localizedHref('en', '/pricing')        -> '/en/pricing'
 *   localizedHref('nl', '/')               -> '/nl'
 *   localizedHref('en', '#features')       -> '#features' (anchor unchanged)
 *   localizedHref('en', 'https://x.com')   -> external URL unchanged
 */
export function localizedHref(locale: Locale, href: string): string {
  if (href.startsWith('#') || href.startsWith('http://') || href.startsWith('https://') || href.startsWith('mailto:')) {
    return href;
  }
  if (href === '/') return `/${locale}`;
  if (href.startsWith('/')) return `/${locale}${href}`;
  return href;
}
