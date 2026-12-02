import Link from 'next/link';
import { Home } from 'lucide-react';
import { DEFAULT_LOCALE, localizedHref } from '@/lib/i18n';

/**
 * Root-level not-found. Next.js 15 requires this when the [locale]
 * segment exists — otherwise the framework falls back to a Pages-
 * Router shim that imports `<Html>` from `next/document`, which the
 * App Router rejects at build time:
 *
 *   Error: <Html> should not be imported outside of pages/_document.
 *   Error occurred prerendering page "/404".
 *
 * The locale-scoped 404 at app/[locale]/not-found.tsx still handles
 * any 404 inside a known locale. This file only catches 404s that
 * happen BEFORE the locale segment matches — typically a request to
 * a path with no locale prefix (e.g. /madeup or /favicon-broken),
 * because the middleware that prefixes the locale doesn't redirect
 * unmatched paths.
 *
 * Kept intentionally minimal — no Header/Footer because those need
 * a locale resolved, and we don't have one here. Use a simple
 * inline brand strip + a single Home CTA that lands on the default
 * locale's homepage.
 */
export default function RootNotFound(): JSX.Element {
  return (
    <main className="min-h-screen bg-bg-base text-ink-1">
      <div className="mx-auto flex min-h-screen max-w-prose flex-col items-center justify-center px-4 py-16 text-center sm:px-6">
        <p className="font-display text-6xl font-semibold tracking-tight text-ink-1 sm:text-7xl">
          404
        </p>
        <h1 className="mt-4 font-display text-2xl font-semibold tracking-tight text-ink-1 sm:text-3xl">
          Page not found
        </h1>
        <p className="mt-3 max-w-prose text-sm text-ink-2 sm:text-base">
          The page you&rsquo;re looking for moved or never existed. Head back to
          the homepage and we&rsquo;ll point you in the right direction.
        </p>
        <Link
          href={localizedHref(DEFAULT_LOCALE, '/')}
          className="mt-6 inline-flex items-center gap-1.5 rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-accent-hover"
        >
          <Home className="h-4 w-4" />
          Vewport homepage
        </Link>
      </div>
    </main>
  );
}
