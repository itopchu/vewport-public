import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { COOKIE_NAME, isLocale, matchLocale, type Locale } from './routing';

/**
 * Per-request next-intl config. Reads the active locale from the
 * `vewport.locale` cookie (set by the user-menu language
 * toggle) and dynamically imports the matching catalog.
 *
 * Dynamic `import('../../messages/<locale>.json')` is what the
 * next-intl plugin (wired in `next.config.js`) statically analyses
 * to know which catalogs to bundle — keep the template literal
 * shape `'../../messages/${locale}.json'`.
 *
 * Resolution order:
 *   1. The `vewport.locale` cookie (the explicit per-user choice).
 *   2. The request's `Accept-Language` header (a first-time visitor has
 *      no cookie — without this step a Turkish browser would render the
 *      English welcome/tour even though the `tr` catalog is complete).
 *   3. `DEFAULT_LOCALE` (en).
 *
 * The dashboard must NEVER crash on a bad locale value — first-time
 * visitors have no cookie, and a stale cookie from an old deployment
 * could carry a removed locale; both fall through `isLocale`/`matchLocale`
 * to a guaranteed-valid `Locale`.
 */
export default getRequestConfig(async () => {
  const c = await cookies();
  const raw = c.get(COOKIE_NAME)?.value;
  const locale: Locale = isLocale(raw)
    ? raw
    : matchLocale((await headers()).get('accept-language'));
  const messages = (await import(`../../messages/${locale}.json`)).default as Record<
    string,
    unknown
  >;
  return { locale, messages };
});
