/**
 * Dashboard (apps/web) locale config.
 *
 * Two locales today — `en` (default) and `nl` (primary launch market,
 * Netherlands). More locales added by appending to `LOCALES` and
 * dropping a sibling `messages/<locale>.json`.
 *
 * Unlike the marketing site, the dashboard does NOT prefix URLs with
 * the locale — it's an auth-gated SaaS, not a public crawled site, so
 * no SEO hreflang concern. The active locale lives in a cookie
 * (`COOKIE_NAME`) set by the user-menu language toggle and read by
 * `src/i18n/request.ts` on every request. Sidesteps the Next 15
 * `[locale]`-only-root #55785 trap that blocks the marketing build —
 * see `reference_marketing_build_55785_diagnosis` memory.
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

/**
 * Display labels for each dashboard locale. `nativeName` is the autonym
 * shown in the language picker (a French user looking for their language
 * sees "Français", not "French"). `englishName` is the same language in
 * English (a second, secondary line in the picker tile) so a user who
 * doesn't recognise an unfamiliar autonym can still identify the option.
 * `flag` is the regional emoji — flags represent a country, not a
 * language, but they're a universal visual shortcut that mirrors what the
 * marketing site already does.
 *
 * `translated` indicates whether a real translated message catalog
 * exists. `false` means the locale ships as an English stub — the
 * LanguageSettingsCard renders those as disabled "Coming soon" options
 * and the UserMenu sub-menu filters them out. As of the 10-locale
 * release every catalog is at full key-parity AND translated, so all
 * entries are `true`; the flag is retained so a future stub locale can
 * be staged without re-plumbing the pickers.
 */
export const LOCALE_LABELS: Record<
  Locale,
  { nativeName: string; englishName: string; flag: string; translated: boolean }
> = {
  en: { nativeName: 'English', englishName: 'English', flag: '🇬🇧', translated: true },
  nl: { nativeName: 'Nederlands', englishName: 'Dutch', flag: '🇳🇱', translated: true },
  de: { nativeName: 'Deutsch', englishName: 'German', flag: '🇩🇪', translated: true },
  fr: { nativeName: 'Français', englishName: 'French', flag: '🇫🇷', translated: true },
  es: { nativeName: 'Español', englishName: 'Spanish', flag: '🇪🇸', translated: true },
  it: { nativeName: 'Italiano', englishName: 'Italian', flag: '🇮🇹', translated: true },
  pt: { nativeName: 'Português', englishName: 'Portuguese', flag: '🇵🇹', translated: true },
  pl: { nativeName: 'Polski', englishName: 'Polish', flag: '🇵🇱', translated: true },
  ru: { nativeName: 'Русский', englishName: 'Russian', flag: '🇷🇺', translated: true },
  tr: { nativeName: 'Türkçe', englishName: 'Turkish', flag: '🇹🇷', translated: true },
};

/**
 * Cookie that pins the active dashboard locale. Namespaced like the
 * other persisted UI state (Zustand `vewport.ui` etc.) so we
 * never collide with Next.js's built-in `NEXT_LOCALE`.
 */
export const COOKIE_NAME = 'vewport.locale';

export function isLocale(value: string | undefined | null): value is Locale {
  return value != null && (LOCALES as readonly string[]).includes(value);
}

/**
 * Pick the best supported dashboard Locale for an `Accept-Language` header.
 *
 * The dashboard is cookie-driven (no URL locale prefix), so a first-time
 * visitor who arrives with no `vewport.locale` cookie would otherwise fall
 * straight to `DEFAULT_LOCALE` (en) — rendering the welcome questionnaire and
 * tour in English even when their browser asks for a language we fully ship
 * (e.g. a Turkish visitor crossing from the marketing site). This resolves the
 * header BEFORE that fallback.
 *
 * Mirrors the marketing site's `matchLocale` (apps/marketing/src/lib/i18n) but
 * is reimplemented here — we never import across apps. We avoid pulling in
 * `negotiator`; the algorithm we need is small:
 *  1. Parse `lang;q=N` tokens, sort by quality descending.
 *  2. For each token try an exact match (`tr`), then a prefix match
 *     (`tr-TR` -> `tr`).
 *  3. First hit wins; otherwise return DEFAULT_LOCALE.
 */
export function matchLocale(acceptLanguage: string | null | undefined): Locale {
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
