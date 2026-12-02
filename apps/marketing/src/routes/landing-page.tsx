import type { Metadata } from 'next';
import Link from 'next/link';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { JsonLd } from '@/components/seo/JsonLd';
import { Eyebrow } from '@/components/v3/Eyebrow';
import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';
import { DotItem } from '@/components/v3/DotItem';
import { FaqGrid } from '@/components/v3/FaqGrid';
import { buttonVariants } from '@/components/v3/button-variants';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { localizedHref, type Locale } from '@/lib/i18n';
import {
  breadcrumbJsonLd,
  faqPageJsonLd,
  softwareApplicationJsonLd,
} from '@/lib/seo/jsonld';

/**
 * Shared renderer for "landing" pages — vertical use-cases AND solution /
 * differentiator pages, v3 "clean, type-led" redesign. Driven entirely by a
 * typed `LandingEntry`, so a new landing page is a registry row + a one-line
 * route wrapper + a scaffold/sitemap entry. ONE renderer, two sections (Rule 14
 * — extend via props, never fork a per-section copy).
 *
 * Structure: hero (eyebrow → h1 → `definition` answer-capsule + CTAs) → Quick
 * Facts answer block → pain points + capabilities → FAQ → hub-and-spoke links.
 * Emits Breadcrumb + SoftwareApplication + FAQPage JSON-LD; the visible FAQ is
 * the same array fed to `faqPageJsonLd`, so structured data never drifts from
 * the page. No ScrollReveal, no decorative icons — type + spacing carry it; the
 * language matches the shipped home/features pages (SectionHead, Panels).
 *
 * EVERY claim in an entry must be literally true of the product (the same
 * content↔structured-data parity rule the JSON-LD builders enforce). No
 * fabricated customers, logos, or metrics — category trust + real capabilities
 * only (see apps/marketing/MARKETING-STRATEGY.md).
 */

export interface LandingFact {
  label: string;
  value: string;
}

export interface LandingCapability {
  title: string;
  body: string;
}

export interface LandingFaq {
  q: string;
  a: string;
}

export interface LandingEntry {
  /** URL slug under the section base path. Stable across locales. */
  slug: string;
  /** Small uppercase chip above the H1. */
  eyebrow: string;
  /** <title> + OG title. */
  metaTitle: string;
  /** <meta name="description">. */
  metaDescription: string;
  /** The visible H1 (outcome-led). */
  h1: string;
  /** A quotable one-sentence answer-capsule under the H1. */
  definition: string;
  /** Machine-readable answer block — visible AND quotable. */
  quickFacts: LandingFact[];
  /** The status-quo pain this page speaks to. */
  painPoints: string[];
  /** What Vewport does about it. */
  capabilities: LandingCapability[];
  /** Visible FAQ — also emitted as FAQPage JSON-LD (parity). */
  faqs: LandingFaq[];
  /** Related guides to cross-link (slugs must exist under /docs). */
  relatedDocs: ReadonlyArray<{ slug: string; label: string }>;
}

export interface LandingBreadcrumb {
  /** Parent crumb label, e.g. 'Use cases' or 'Features'. */
  parentLabel: string;
  /** Locale-relative path the parent crumb links to, e.g. '/customers'. */
  parentPath: string;
}

/**
 * Shared metadata factory. `path` is the locale-relative page path
 * (e.g. '/use-cases/restaurants' or '/solutions/eu-hosted-gdpr-digital-signage').
 */
export function landingMetadata(
  locale: Locale,
  path: string,
  entry: LandingEntry,
): Metadata {
  const url = `${siteConfig.url}/${locale}${path}`;
  return {
    title: entry.metaTitle,
    description: entry.metaDescription,
    alternates: pageAlternates(locale, path),
    openGraph: {
      title: entry.metaTitle,
      description: entry.metaDescription,
      url,
      type: 'website',
      locale,
    },
    twitter: {
      card: 'summary_large_image',
      title: entry.metaTitle,
      description: entry.metaDescription,
    },
  };
}

interface LandingPageBodyProps {
  locale: Locale;
  /** Locale-relative page path, used for the breadcrumb self-link. */
  path: string;
  entry: LandingEntry;
  breadcrumb: LandingBreadcrumb;
  /** Stable id for the JSON-LD <script> (e.g. `vertical-restaurants`). */
  jsonLdId: string;
}

export function LandingPageBody({
  locale,
  path,
  entry,
  breadcrumb,
  jsonLdId,
}: LandingPageBodyProps): JSX.Element {
  return (
    <>
      <JsonLd
        id={jsonLdId}
        data={[
          breadcrumbJsonLd(locale, [
            { label: siteConfig.name, path: '/' },
            { label: breadcrumb.parentLabel, path: breadcrumb.parentPath },
            { label: entry.eyebrow, path },
          ]),
          softwareApplicationJsonLd(locale),
          faqPageJsonLd(entry.faqs),
        ]}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Hero — centered headline over the aurora backdrop */}
        <section className="bg-aurora">
          <div className="mx-auto max-w-screen px-4 pb-12 pt-14 sm:px-6 sm:pt-24 lg:px-8 lg:pb-16">
            <div className="mx-auto flex max-w-2xl flex-col items-center text-center">
              <Eyebrow label={entry.eyebrow} />
              <h1 className="t-display mt-4 text-ink-1">{entry.h1}</h1>
              <p className="t-lead mt-5 max-w-xl text-ink-2">
                {entry.definition}
              </p>
              <div className="mt-8 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
                <a
                  href={siteConfig.links.register()}
                  className={buttonVariants({ variant: 'primary', size: 'lg' })}
                >
                  Start free
                </a>
                <Link
                  href={localizedHref(locale, '/pricing')}
                  className={buttonVariants({ variant: 'secondary', size: 'lg' })}
                >
                  See pricing
                </Link>
              </div>
            </div>
          </div>
        </section>

        {/* Quick facts — machine-readable answer block */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8">
            <Eyebrow label="Quick facts" />
            <dl className="mt-6 grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
              {entry.quickFacts.map((fact) => (
                <Panel key={fact.label} as="div">
                  <dt className="text-xs font-medium uppercase tracking-wide text-ink-3">
                    {fact.label}
                  </dt>
                  <dd className="mt-2 text-sm leading-relaxed text-ink-1">
                    {fact.value}
                  </dd>
                </Panel>
              ))}
            </dl>
          </div>
        </section>

        {/* Pain + capabilities */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto grid max-w-screen gap-10 px-4 py-12 sm:px-6 sm:py-16 lg:grid-cols-[1fr_1.6fr] lg:gap-12 lg:px-8">
            <div>
              <h2 className="t-h2 text-ink-1">The problem today</h2>
              <ul className="mt-6 space-y-3">
                {entry.painPoints.map((point) => (
                  <DotItem key={point} className="text-sm leading-relaxed text-ink-2">
                    {point}
                  </DotItem>
                ))}
              </ul>
            </div>
            <div>
              <h2 className="t-h2 text-ink-1">What Vewport does</h2>
              <div className="mt-6 grid gap-3 sm:grid-cols-2 sm:gap-4">
                {entry.capabilities.map((cap) => (
                  <Panel key={cap.title} as="div" interactive>
                    <h3 className="t-card-title text-ink-1">{cap.title}</h3>
                    <p className="mt-2 text-sm leading-relaxed text-ink-2">
                      {cap.body}
                    </p>
                  </Panel>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* FAQ — visible + mirrored in FAQPage JSON-LD */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8">
            <SectionHead title="Frequently asked" className="mb-8" />
            <FaqGrid items={entry.faqs} interactive />

            {/* Hub-and-spoke internal links */}
            <div className="mt-10 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <span className="text-ink-3">Related:</span>
              {entry.relatedDocs.map((doc) => (
                <Link
                  key={doc.slug}
                  href={localizedHref(locale, `/docs/${doc.slug}`)}
                  className="link-underline text-ink-2 hover:text-ink-1"
                >
                  {doc.label}
                </Link>
              ))}
              <Link
                href={localizedHref(locale, '/features')}
                className="link-underline text-ink-2 hover:text-ink-1"
              >
                All features
              </Link>
            </div>
          </div>
        </section>

        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
