import { NextResponse, type NextRequest } from 'next/server';
import { DEFAULT_LOCALE, isLocale, matchLocale } from '@/lib/i18n/config';

/**
 * Locale routing middleware.
 *
 * Every public marketing URL is locale-prefixed (e.g. /en/pricing,
 * /nl/pricing). When a visitor lands on an unprefixed path:
 *   1. Read a `NEXT_LOCALE` cookie if it exists (from a previous visit
 *      or an explicit locale switch).
 *   2. Otherwise pick the best locale match for Accept-Language.
 *   3. 307-redirect to the same path under that locale prefix.
 *
 * 307 (not 308) so the browser preserves the request method but does
 * NOT cache the redirect — visitors who change their language later
 * get re-routed immediately.
 */
export function middleware(request: NextRequest): NextResponse | undefined {
  const { pathname, search } = request.nextUrl;
  const firstSegment = pathname.split('/')[1] ?? '';

  if (isLocale(firstSegment)) {
    // Already locale-prefixed — annotate the request so the root layout
    // can read the active locale (used for the <html lang="..."> tag).
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set('x-locale', firstSegment);
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  const cookieLocale = request.cookies.get('NEXT_LOCALE')?.value;
  const locale =
    cookieLocale && isLocale(cookieLocale)
      ? cookieLocale
      : matchLocale(request.headers.get('accept-language'));

  const url = request.nextUrl.clone();
  url.pathname = `/${locale}${pathname === '/' ? '' : pathname}`;
  url.search = search;
  return NextResponse.redirect(url, 307);
}

/**
 * Run on every request EXCEPT Next internals + static + API + the
 * favicon. Without these excludes the middleware would attempt to
 * rewrite `/_next/static/...` and break every asset.
 */
export const config = {
  matcher: [
    '/((?!_next/|api/|favicon\\.ico|robots\\.txt|sitemap\\.xml|llms\\.txt|feed\\.xml|indexnow-key\\.txt|opengraph-image|twitter-image|icon|apple-icon).*)',
  ],
};

// Re-export to satisfy DEFAULT_LOCALE awareness even though we don't
// ship an explicit alias — keeps the bundle from tree-shaking the
// constant out of edge runtime.
export const _DEFAULT_LOCALE = DEFAULT_LOCALE;
