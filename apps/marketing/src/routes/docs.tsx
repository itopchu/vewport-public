import type { Metadata } from 'next';
// v3 "clean, type-led" redesign of the docs index. Shared shell + SEO/metadata
// (breadcrumb + ItemList JSON-LD parity, pageAlternates, i18n) reused unchanged.
// The content model renders as a clean label/value spec table and each guide
// group as a SectionHead + a grid of interactive cards — no ScrollReveal, no
// decorative icons; the hierarchy is carried by type and spacing alone.
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { JsonLd } from '@/components/seo/JsonLd';
import { Eyebrow } from '@/components/v3/Eyebrow';
import { SectionHead } from '@/components/v3/SectionHead';
import { ContentModelRows } from '@/components/v3/docs/ContentModelRows';
import { DocsSearch } from '@/components/v3/docs/DocsSearch';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { getMessages, type Locale } from '@/lib/i18n';
import { breadcrumbJsonLd, itemListJsonLd } from '@/lib/seo/jsonld';
import { DOCS_ARTICLES, localizedGuideTitle } from '@/content/user-guide/registry';

export function docsMetadata(locale: Locale): Metadata {
  const title = 'Docs — guides for building and operating Vewport screens';
  const description =
    'Step-by-step guides for Vewport: getting started, the designer, compositions, playlists, pairing screens, video walls, schedules, and admin. Written for operators.';
  return {
    title,
    description,
    alternates: pageAlternates(locale, '/docs'),
    openGraph: {
      title,
      description,
      url: `${siteConfig.url}/${locale}/docs`,
      type: 'website',
      locale,
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export function DocsIndexBody({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).docs.index;

  return (
    <>
      <JsonLd
        id="docs-jsonld"
        data={[
          breadcrumbJsonLd(locale, [
            { label: siteConfig.name, path: '/' },
            { label: t.breadcrumb, path: '/docs' },
          ]),
          itemListJsonLd(
            DOCS_ARTICLES.map((a) => ({
              name: localizedGuideTitle(locale, a.slug),
              description: a.summary,
            })),
          ),
        ]}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Hero — the one place bg-aurora is allowed */}
        <section className="bg-aurora">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-20 lg:px-8 lg:py-28">
            <Eyebrow label={t.eyebrow} />
            <h1 className="t-display mt-4 max-w-3xl text-ink-1">{t.title}</h1>
            <p className="t-lead mt-5 max-w-[42rem] text-ink-2">{t.subtitle}</p>
          </div>
        </section>

        {/* Content model — the "book analogy" as a clean spec table */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8">
            <SectionHead
              title={t.modelHeading}
              lead={t.modelSubheading}
              className="mb-8"
            />
            <ContentModelRows analogyLabel={t.modelAnalogyLabel} className="max-w-4xl" />
          </div>
        </section>

        {/* Search + grouped guide cards (DocsSearch renders the grouped view
            when the query is empty, or a flat filtered grid otherwise). */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8">
            <DocsSearch locale={locale} groupTitles={t.groups} />
          </div>
        </section>

        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
