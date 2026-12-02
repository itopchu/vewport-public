import type { Metadata } from 'next';
import { JsonLd } from '@/components/seo/JsonLd';
import { organizationJsonLd, webSiteJsonLd } from '@/lib/seo/jsonld';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { type Locale } from '@/lib/i18n/config';
import { getMessages } from '@/lib/i18n';
import { ConsentBanner } from '@/components/consent/ConsentBanner';
import { ConsentScripts } from '@/components/consent/ConsentScripts';
import { AttributionCapture } from '@/components/AttributionCapture';
import { WebVitals } from '@/components/WebVitals';

/**
 * Shared per-locale layout content.
 *
 * Each concrete `app/<locale>/layout.tsx` calls `localeLayoutMetadata`
 * and renders `<LocaleLayoutBody>` so the layout body lives in exactly
 * one file. The reason the locale segment is no longer dynamic
 * (`[locale]`) is Next.js issue #55785: when ANY dynamic segment exists
 * at the root of the App Router, Next emits a synthetic Pages-Router
 * `/_error` shim during `next build`, which imports `<Html>` from
 * `next/document` and crashes prerender with:
 *
 *   Error: <Html> should not be imported outside of pages/_document.
 *
 * Removing the dynamic root segment removes the trigger. Routes are
 * now concrete (`app/en/...`, `app/nl/...`, ...) and Next emits the
 * App-Router 404/500 pages instead.
 *
 * The root `app/layout.tsx` still owns `<html>` and `<body>`. Each
 * per-locale layout is a body-injection layer: it adds JSON-LD and
 * the per-locale metadata factory, then renders `{children}` as a
 * fragment so we don't end up with nested `<html>` tags.
 */

export function localeLayoutMetadata(locale: Locale): Metadata {
  // A correct default (locale home) for any page that forgets to set its own.
  // Every page factory SHOULD set its own `pageAlternates(locale, path)` —
  // App Router replaces (does not merge) this object at the page boundary.
  return { alternates: pageAlternates(locale, '/') };
}

interface LocaleLayoutBodyProps {
  locale: Locale;
  children: React.ReactNode;
}

export function LocaleLayoutBody({ locale, children }: LocaleLayoutBodyProps): JSX.Element {
  const { consent } = getMessages(locale);
  return (
    <>
      <JsonLd
        id="org-website"
        data={[organizationJsonLd({ locale }), webSiteJsonLd({ locale })]}
      />
      {children}
      <AttributionCapture />
      <WebVitals />
      <ConsentScripts />
      <ConsentBanner locale={locale} copy={consent} />
    </>
  );
}
