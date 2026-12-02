import type { Metadata, Viewport } from 'next';
import { Inter, Space_Grotesk, JetBrains_Mono } from 'next/font/google';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages } from 'next-intl/server';
import { buildGoogleFontsHref } from '@vewport/shared-types';
import { Providers } from './providers';
import '@/styles/globals.css';

// Subset coverage drives which glyphs render natively vs fall back to a
// tofu/box. Loading only 'latin' is why accented European letters (ö, ş, ğ,
// ł, č, ż …) and Cyrillic/Greek showed as garbage. Inter + JetBrains Mono
// publish latin-ext/cyrillic/greek; Space Grotesk only publishes latin +
// latin-ext (requesting cyrillic/greek there fails the build), so Cyrillic/
// Greek headings fall back to the sans (Inter) which covers them. Arabic and
// other non-Latin scripts for *designer content* are handled separately
// (script-specific Noto faces) — this covers the app chrome.
const fontSans = Inter({
  subsets: ['latin', 'latin-ext', 'cyrillic', 'greek'],
  display: 'swap',
  variable: '--font-sans',
});

const fontDisplay = Space_Grotesk({
  subsets: ['latin', 'latin-ext'],
  display: 'swap',
  variable: '--font-display',
});

const fontMono = JetBrains_Mono({
  subsets: ['latin', 'latin-ext', 'cyrillic', 'greek'],
  display: 'swap',
  variable: '--font-mono',
});

export const metadata: Metadata = {
  title: {
    default: 'Vewport',
    template: '%s · Vewport',
  },
  description: 'Design, schedule, and ship beautiful digital signage.',
  // Icons are picked up automatically from src/app/icon.svg via the
  // Next.js file-convention (App Router). No manual `icons:` mapping
  // needed; declaring one here would override the generated link tag
  // with a path that does not exist.
};

export const viewport: Viewport = {
  themeColor: '#0a0a0f',
  colorScheme: 'dark',
  // Draw edge-to-edge so the `env(safe-area-inset-*)` values (exposed as the
  // --safe-* tokens) report real insets on notched devices (R-009). Chrome that
  // sits at a screen edge (topbar, mobile drawer) pads itself with --safe-*;
  // on non-notched devices the insets are 0px, so this is a no-op there.
  viewportFit: 'cover',
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<JSX.Element> {
  // Locale + messages come from `src/i18n/request.ts` (cookie-based,
  // defaults to `en`). The root layout becomes dynamic because of
  // these reads — fine for the dashboard (auth-gated, dynamic
  // already). `<html lang>` reflects the active locale for screen
  // readers / browser language hints.
  const locale = await getLocale();
  const messages = await getMessages();
  return (
    <html
      lang={locale}
      className={`${fontSans.variable} ${fontDisplay.variable} ${fontMono.variable} dark`}
      suppressHydrationWarning
    >
      <head>
        {/*
          Designer-CONTENT fonts (distinct from the app-chrome faces loaded
          via next/font above). The designer offers a multi-script set —
          Noto Sans (Latin/Cyrillic/Greek) + Noto Sans Arabic / Noto Naskh
          Arabic (Arabic) — and the operator's text elements reference these
          families by name on the Fabric canvas. We load them with the SAME
          Google Fonts stylesheet the player uses (see apps/player/index.html
          and packages/shared-types/src/fonts.ts) so the designer canvas and
          the on-screen player render byte-identical glyphs (WYSIWYG). The
          designer canvas additionally awaits document.fonts.ready before its
          first text render (see CanvasMount) so the initial paint uses the
          correct face rather than tofu / a fallback that swaps in later.
        */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        {/* eslint-disable-next-line @next/next/google-font-preconnect */}
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        {/* GENERATED from buildGoogleFontsHref() (packages/shared-types/src/fonts.ts,
            ADR 179) so the designer canvas loads EXACTLY the curated faces the
            player does (WYSIWYG) and can never drift from the catalogue. */}
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link rel="stylesheet" href={buildGoogleFontsHref()} />
        {/* Pre-paint theme bootstrap — applies the persisted light
            theme before first paint so there's no dark→light flash.
            Dark is the default (matches the SSR `dark` class), so a
            missing/`dark` value is a no-op. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "try{var s=localStorage.getItem('vewport.ui');if(s){var t=(JSON.parse(s)||{}).state;if(t&&t.theme==='light'){var e=document.documentElement;e.setAttribute('data-theme','light');e.classList.remove('dark');e.style.colorScheme='light';}}}catch(_){}",
          }}
        />
      </head>
      <body className="min-h-screen bg-bg-primary text-text-primary antialiased">
        <NextIntlClientProvider messages={messages} locale={locale}>
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
