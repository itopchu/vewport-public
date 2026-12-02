import type { Metadata } from 'next';
import Link from 'next/link';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { JsonLd } from '@/components/seo/JsonLd';
import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { localizedHref, type Locale } from '@/lib/i18n';
import { breadcrumbJsonLd, definedTermSetJsonLd } from '@/lib/seo/jsonld';
import { GLOSSARY_TERMS } from '@/content/glossary/registry';

/**
 * /glossary — a definition-first pillar page. Each term is an answer-first
 * paragraph (anchored by id so it can be deep-linked and cited individually),
 * mirrored into a DefinedTermSet JSON-LD. This is the kind of neutral,
 * definitional content AI answer engines quote; copy is inline English for
 * launch (the verticals / comparisons convention).
 *
 * v3 "clean, type-led": a centered hero headline, a quick-jump term index, and
 * each definition rendered in a hairline Panel as a clean dt/dd pair. No
 * ScrollReveal, no decorative icons — the pillar structure is carried by type
 * and spacing alone.
 */

const PAGE_TITLE = 'Digital signage glossary — terms & definitions';
const PAGE_DESCRIPTION =
  'Plain-language definitions of digital-signage terms — players, video walls, dayparting, proof of play, HLS, cloud vs on-prem, and more.';

export function glossaryMetadata(locale: Locale): Metadata {
  return {
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
    alternates: pageAlternates(locale, '/glossary'),
    openGraph: {
      title: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
      url: `${siteConfig.url}/${locale}/glossary`,
      type: 'website',
      locale,
    },
    twitter: { card: 'summary_large_image', title: PAGE_TITLE, description: PAGE_DESCRIPTION },
  };
}

export function GlossaryPageBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <>
      <JsonLd
        id="glossary"
        data={[
          breadcrumbJsonLd(locale, [
            { label: siteConfig.name, path: '/' },
            { label: 'Glossary', path: '/glossary' },
          ]),
          definedTermSetJsonLd(locale, GLOSSARY_TERMS),
        ]}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Hero — the one place bg-aurora is allowed */}
        <section className="bg-aurora">
          <div className="mx-auto max-w-3xl px-4 pb-10 pt-14 text-center sm:px-6 sm:pt-20 lg:px-8">
            <SectionHead
              align="center"
              eyebrow="Glossary"
              title="Digital signage glossary"
              lead="Plain-language definitions of the terms you’ll meet when you set up and run digital signage — and how each one works in Vewport."
            />
          </div>
        </section>

        {/* Term index — quick jump links */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-8 sm:px-6 lg:px-8">
            <nav aria-label="Glossary terms" className="flex flex-wrap gap-x-4 gap-y-2">
              {GLOSSARY_TERMS.map((t) => (
                <a
                  key={t.id}
                  href={`#${t.id}`}
                  className="link-underline text-sm text-ink-2 hover:text-ink-1"
                >
                  {t.term}
                </a>
              ))}
            </nav>
          </div>
        </section>

        {/* Definitions */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-3xl px-4 pb-12 sm:px-6 sm:pb-16 lg:px-8 lg:pb-24">
            <dl className="grid gap-3 sm:gap-4">
              {GLOSSARY_TERMS.map((t) => (
                <div key={t.id} id={t.id} className="scroll-mt-24">
                  <Panel as="div">
                    <dt className="t-card-title text-ink-1">{t.term}</dt>
                    <dd className="mt-2 text-sm leading-relaxed text-ink-2">{t.definition}</dd>
                  </Panel>
                </div>
              ))}
            </dl>

            {/* Hub-and-spoke internal links */}
            <div className="mt-10 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <span className="t-label text-ink-3">Go deeper:</span>
              <Link href={localizedHref(locale, '/docs')} className="link-underline text-ink-2 hover:text-ink-1">
                Documentation
              </Link>
              <Link href={localizedHref(locale, '/features')} className="link-underline text-ink-2 hover:text-ink-1">
                All features
              </Link>
              <Link href={localizedHref(locale, '/pricing')} className="link-underline text-ink-2 hover:text-ink-1">
                Pricing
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
