import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import { siteConfig } from '@/lib/site-config';
import { CONSENT_BOOTSTRAP } from '@/lib/consent';
import { DEFAULT_LOCALE, isLocale } from '@/lib/i18n/config';
import './globals.css';

/**
 * Self-hosted web fonts — Vercel's Geist family (the `geist` package wraps
 * next/font with bundled font files: zero runtime requests, no layout shift).
 * Exposes the CSS variables consumed by the type stacks in `globals.css`:
 *   --font-geist-sans → body + display headings (var(--font-sans) / --font-display)
 *   --font-geist-mono → data / code / eyebrows  (var(--font-mono))
 * Geist covers Latin + Latin-ext; non-Latin scripts (e.g. Cyrillic) fall back
 * to the system-ui stack declared in globals.css.
 */

/**
 * Root layout — owns `<html>` and `<body>`.
 *
 * WHY THE LANG IS READ FROM A HEADER (WCAG 2.2 SC 3.1.1):
 * this is the only element in the tree that renders `<html>`, and a
 * per-locale layout at `app/<locale>/layout.tsx` cannot re-open it —
 * so a hardcoded `lang="en"` would announce the Turkish and Russian
 * pages in an English screen-reader voice. `src/middleware.ts` already
 * stamps `x-locale` on every locale-prefixed request, so the root
 * reads that header and emits the real language tag.
 *
 * The cost is that `await headers()` makes the root layout — and every
 * route rendered inside it — dynamic. This is now the ONLY source of
 * that cost: the per-locale `export const dynamic = 'force-dynamic'`
 * that used to sit in every `app/<locale>/layout.tsx` was removed in
 * the Phase 7 (ADR 194) perf pass. It was redundant dead configuration
 * — a `next build` with it removed still renders every page route `ƒ`
 * (dynamic), proving this `headers()` call was already forcing the
 * same outcome. Its own justifying comment ("the only Next 15.5.x
 * configuration that gets through #55785") was also stale: issue
 * #55785 was fixed via `NODE_ENV=production` in the Dockerfile build
 * stage (see `docker/marketing.Dockerfile`), unrelated to `dynamic`.
 *
 * Net effect: removing it was safe cleanup, not a performance fix —
 * this app is still fully per-request dynamic. Making it static/ISR
 * would require resolving `lang` WITHOUT `headers()` (e.g. from the
 * concrete locale segment each `app/<locale>/layout.tsx` already
 * knows), which is a real behavior change and out of scope here —
 * flagged, not attempted.
 */

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Allow zoom for accessibility — never set maximumScale=1.
  // Edge-to-edge so env(safe-area-inset-*) reports real insets on notched
  // devices (R-009); 0px elsewhere, so non-notched is unchanged.
  viewportFit: 'cover',
  // Browser-chrome tint. These are the sRGB renderings of --bg-base in
  // globals.css at the brand hue 263 (dark oklch(16% .022 263), light
  // oklch(95.2% .012 263)) — keep them in step if that ramp moves.
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#080d17' },
    { media: '(prefers-color-scheme: light)', color: '#ebeff7' },
  ],
};

/**
 * Pre-paint theme bootstrap. Runs before first paint so a stored (or
 * system-preferred) light theme is applied with no dark→light flash.
 * Kept as a minified string — it must not depend on any bundle.
 */
const THEME_BOOTSTRAP = `try{var t=localStorage.getItem('vewport.marketing.theme');if(t!=='dark'){var e=document.documentElement;e.setAttribute('data-theme','light');e.style.colorScheme='light';}}catch(_){}`;

export const metadata: Metadata = {
  metadataBase: new URL(siteConfig.url),
  title: {
    default: `${siteConfig.name} — ${siteConfig.tagline}`,
    template: `%s · ${siteConfig.name}`,
  },
  description:
    'Design, schedule, and operate digital signage from one workspace. Run unattended on any browser-based screen.',
  openGraph: {
    title: `${siteConfig.name} — ${siteConfig.tagline}`,
    description:
      'Design, schedule, and operate digital signage from one workspace. Run unattended on any browser-based screen.',
    url: siteConfig.url,
    siteName: siteConfig.name,
    locale: 'en_US',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: `${siteConfig.name} — ${siteConfig.tagline}`,
  },
  robots: { index: true, follow: true },
  // Search-engine / AI domain-ownership tokens. Rendered as <meta> tags so
  // Google Search Console + Bing Webmaster Tools can verify the property and
  // we can submit the sitemap. Safe to expose (that is what verification meta
  // IS); each is omitted when its env is unset (the dark default).
  verification: {
    google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION || undefined,
    yandex: process.env.NEXT_PUBLIC_YANDEX_VERIFICATION || undefined,
    other: process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION
      ? { 'msvalidate.01': process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION }
      : undefined,
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<JSX.Element> {
  // `x-locale` is set by src/middleware.ts on every locale-prefixed request.
  // Anything else (a direct hit that middleware did not annotate) falls back
  // to the default locale rather than guessing.
  const requestLocale = (await headers()).get('x-locale');
  const lang =
    requestLocale !== null && isLocale(requestLocale) ? requestLocale : DEFAULT_LOCALE;

  return (
    <html
      lang={lang}
      suppressHydrationWarning
      className={`${GeistSans.variable} ${GeistMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
        {/* Google Consent Mode v2 — default DENIED, before any tracker loads. */}
        <script dangerouslySetInnerHTML={{ __html: CONSENT_BOOTSTRAP }} />
      </head>
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
