'use client';

import { usePathname } from 'next/navigation';
import { getMessages, isLocale, LOCALES, type Locale } from '@/lib/i18n';

interface LocaleSwitcherProps {
  locale: Locale;
}

/**
 * Native <select> language switcher. Lives in the marketing-site
 * header, on every page. On change it:
 *  - rewrites the first segment of the current pathname to the new
 *    locale (e.g. /en/pricing → /nl/pricing),
 *  - sets the NEXT_LOCALE cookie so the middleware respects the
 *    user's choice on later unprefixed visits,
 *  - hard-navigates (window.location.assign) so the request runs
 *    through middleware again, the root <html lang="..."> updates,
 *    and crawlers / screen readers see the right locale immediately.
 *
 * Soft-navigation via router.push() would work for content but
 * would leave the html lang attribute stale until the next reload —
 * unacceptable for a11y (screen readers) and slightly off for SEO.
 */
export function LocaleSwitcher({ locale }: LocaleSwitcherProps): JSX.Element {
  const pathname = usePathname();
  const messages = getMessages(locale);

  const handleChange = (event: React.ChangeEvent<HTMLSelectElement>): void => {
    const next = event.target.value;
    if (!isLocale(next) || next === locale) return;

    document.cookie = `NEXT_LOCALE=${next}; path=/; max-age=31536000; samesite=lax`;

    const currentPath = pathname ?? `/${locale}`;
    const segments = currentPath.split('/');
    const firstSegment = segments[1] ?? '';
    let nextPath: string;
    if (firstSegment && isLocale(firstSegment)) {
      segments[1] = next;
      nextPath = segments.join('/') || `/${next}`;
    } else {
      nextPath = `/${next}`;
    }
    window.location.assign(nextPath);
  };

  return (
    <label className="relative inline-flex items-center">
      <span className="sr-only">{messages.chrome.localeSwitcherLabel}</span>
      <select
        aria-label={messages.chrome.localeSwitcherLabel}
        value={locale}
        onChange={handleChange}
        /* 44px tall below `lg` — the touch floor `components/v3/button-variants.ts`
           bakes into every sized button. `shrink-0` stops the header flex row
           squeezing it back under the floor. Unchanged from `lg` up. */
        className="h-9 shrink-0 rounded-md border border-line bg-bg-elevated px-1.5 sm:px-2 text-sm text-ink-1 transition-colors hover:border-line-strong focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring max-lg:h-11"
      >
        {LOCALES.map((code) => (
          // Language code only (EN, NL, …) — no country flag/tag; a
          // flag implies a country, not a language. The native name
          // stays in the aria-label for screen readers / crawlers.
          <option key={code} value={code}>
            {code.toUpperCase()}
          </option>
        ))}
      </select>
    </label>
  );
}
