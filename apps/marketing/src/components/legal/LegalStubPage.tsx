import type { ReactNode } from 'react';
// v3 "clean, type-led" redesign of the shared legal/stub layout. The shared
// shell (Header + CtaBand + Footer) and the BreadcrumbList JSON-LD are reused
// unchanged. The hero is a left-aligned SectionHead in the one allowed bg-aurora
// band; the body is a readable max-w-prose typographic column. No ScrollReveal,
// no decorative icons — the hierarchy is carried by type and spacing alone.
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { JsonLd } from '@/components/seo/JsonLd';
import { SectionHead } from '@/components/v3/SectionHead';
import { siteConfig } from '@/lib/site-config';
import { type Locale } from '@/lib/i18n';
import { breadcrumbJsonLd } from '@/lib/seo/jsonld';

/**
 * Shared layout for short marketing pages that don't need their own
 * bespoke chrome — currently /privacy, /terms, /cookie-policy, /contact.
 * Single readable max-w-prose column, left-aligned header, full marketing
 * chrome (Header + CtaBand + Footer), automatic BreadcrumbList JSON-LD.
 */
interface LegalStubPageProps {
  locale: Locale;
  /** Path under the locale, e.g. '/privacy' — used by the
   *  breadcrumb + canonical helpers. */
  path: string;
  /** Plain eyebrow label above the H1. */
  eyebrow: string;
  title: string;
  /** Short paragraph under the H1. */
  intro: string;
  /** Main body — pass markdown-shaped JSX (h2/p/ul/ol/table). The
   *  prose-tone CSS classes are applied by the wrapper. */
  children: ReactNode;
}

export function LegalStubPage({
  locale,
  path,
  eyebrow,
  title,
  intro,
  children,
}: LegalStubPageProps): JSX.Element {
  return (
    <>
      <JsonLd
        id={`stub-${path.replace(/\//g, '-')}`}
        data={breadcrumbJsonLd(locale, [
          { label: siteConfig.name, path: '/' },
          { label: title, path },
        ])}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Hero — the one place bg-aurora is allowed. Left-aligned. */}
        <section className="bg-aurora">
          <div className="mx-auto max-w-prose px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-20">
            <SectionHead eyebrow={eyebrow} title={title} lead={intro} />
          </div>
        </section>

        {/* Body — a readable typographic column. */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-prose px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-20">
            <div className="space-y-4 text-sm leading-relaxed text-ink-2 [&_a]:font-medium [&_a]:text-accent-fg [&_a]:underline [&_code]:font-mono [&_code]:text-xs [&_code]:text-ink-1 [&_h2]:mb-2 [&_h2]:mt-10 [&_h2]:font-display [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-ink-1 [&_h2:first-child]:mt-0 [&_h3]:mb-1 [&_h3]:mt-6 [&_h3]:font-display [&_h3]:text-base [&_h3]:font-semibold [&_h3]:text-ink-1 [&_li]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_strong]:text-ink-1 [&_table]:my-4 [&_table]:w-full [&_table]:border-collapse [&_table]:text-left [&_td]:border-b [&_td]:border-line [&_td]:py-2 [&_td]:pr-4 [&_td]:align-top [&_th]:border-b [&_th]:border-line-strong [&_th]:py-2 [&_th]:pr-4 [&_th]:font-medium [&_th]:text-ink-1 [&_ul]:list-disc [&_ul]:pl-5">
              {children}
            </div>
          </div>
        </section>

        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
