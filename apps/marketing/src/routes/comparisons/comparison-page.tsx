import type { Metadata } from 'next';
import Link from 'next/link';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { JsonLd } from '@/components/seo/JsonLd';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { localizedHref, type Locale } from '@/lib/i18n';
import { breadcrumbJsonLd, faqPageJsonLd } from '@/lib/seo/jsonld';
import { getComparison } from '@/content/comparisons/registry';

/**
 * Shared renderer for every /compare/<slug> competitor page. Honest, dated
 * head-to-head: a two-column table, an explicit "where they may fit better"
 * section, and an FAQ. Emits ONLY Breadcrumb + our own FAQPage JSON-LD — never
 * Review/Product/Rating schema about a competitor (see registry guardrails).
 */

export function comparisonMetadata(locale: Locale, slug: string): Metadata {
  const c = getComparison(slug);
  const url = `${siteConfig.url}/${locale}/compare/${slug}`;
  return {
    title: c.metaTitle,
    description: c.metaDescription,
    alternates: pageAlternates(locale, `/compare/${slug}`),
    openGraph: {
      title: c.metaTitle,
      description: c.metaDescription,
      url,
      type: 'website',
      locale,
    },
    twitter: {
      card: 'summary_large_image',
      title: c.metaTitle,
      description: c.metaDescription,
    },
  };
}

interface ComparisonPageBodyProps {
  locale: Locale;
  slug: string;
}

export function ComparisonPageBody({ locale, slug }: ComparisonPageBodyProps): JSX.Element {
  const c = getComparison(slug);
  const path = `/compare/${slug}`;

  return (
    <>
      <JsonLd
        id={`compare-${slug}`}
        data={[
          breadcrumbJsonLd(locale, [
            { label: siteConfig.name, path: '/' },
            { label: 'Compare', path: '/compare' },
            { label: `vs ${c.competitor}`, path },
          ]),
          faqPageJsonLd(c.faqs),
        ]}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Hero */}
        <section className="bg-aurora">
          <div className="mx-auto max-w-3xl px-4 pb-12 pt-14 text-center sm:px-6 sm:pt-20 lg:px-8">
            <p className="eyebrow">Comparison</p>
            <h1 className="mt-4 font-display text-4xl font-semibold leading-[1.1] tracking-tight text-ink-1 sm:text-5xl">
              {c.h1}
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-ink-2 sm:text-lg">
              {c.intro}
            </p>
            {/* Visible freshness signal — answer engines + readers weight a
                recent, dated comparison; mirrors the registry `verifiedOn`. */}
            <p className="mt-4 text-xs font-medium uppercase tracking-wide text-ink-3">
              Last updated {c.verifiedOn}
            </p>
            <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <a
                href={siteConfig.links.register()}
                className="inline-flex h-11 items-center justify-center rounded-md bg-accent px-5 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
              >
                Start free
              </a>
              <Link
                href={localizedHref(locale, '/pricing')}
                className="inline-flex h-11 items-center justify-center rounded-md border border-line px-5 text-sm font-medium text-ink-1 transition-colors hover:border-line-strong hover:bg-bg-subtle"
              >
                See pricing
              </Link>
            </div>
          </div>
        </section>

        {/* Head-to-head table */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-14 sm:px-6 lg:px-8">
            <div className="overflow-hidden rounded-xl border border-line">
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">
                  {siteConfig.name} compared with {c.competitor}
                </caption>
                <thead>
                  <tr className="bg-bg-inset">
                    <th scope="col" className="w-1/4 px-4 py-3 font-display text-xs font-semibold uppercase tracking-wide text-ink-3">
                      &nbsp;
                    </th>
                    <th scope="col" className="px-4 py-3 font-display text-sm font-semibold text-accent-fg">
                      {siteConfig.name}
                    </th>
                    <th scope="col" className="px-4 py-3 font-display text-sm font-semibold text-ink-2">
                      {c.competitor}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {c.rows.map((row, i) => (
                    <tr key={row.dimension} className={i % 2 === 1 ? 'bg-bg-inset/40' : undefined}>
                      <th scope="row" className="border-t border-line px-4 py-3 align-top font-medium text-ink-1">
                        {row.dimension}
                      </th>
                      <td className="border-t border-line px-4 py-3 align-top leading-relaxed text-ink-1">
                        {row.vewport}
                      </td>
                      <td className="border-t border-line px-4 py-3 align-top leading-relaxed text-ink-3">
                        {row.competitor}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-ink-3">
              {c.competitor} details are list-level and last checked {c.verifiedOn} — vendor
              plans change, so please re-verify on their site before deciding.
            </p>
          </div>
        </section>

        {/* Honest counter-positioning */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-prose px-4 py-12 sm:px-6 lg:px-8">
            <h2 className="font-display text-2xl font-semibold text-ink-1">
              Where {c.competitor} may fit you better
            </h2>
            <ul className="mt-5 space-y-3">
              {c.counterPositioning.map((point) => (
                <li key={point} className="flex gap-2.5 text-sm leading-relaxed text-ink-2">
                  <span aria-hidden="true" className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-line-strong" />
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* FAQ — visible + mirrored in FAQPage JSON-LD */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-prose px-4 pb-16 sm:px-6 lg:px-8">
            <h2 className="font-display text-2xl font-semibold text-ink-1">
              Frequently asked
            </h2>
            <dl className="mt-6 space-y-6">
              {c.faqs.map((faq) => (
                <div key={faq.q}>
                  <dt className="font-display text-base font-semibold text-ink-1">{faq.q}</dt>
                  <dd className="mt-1.5 text-sm leading-relaxed text-ink-2">{faq.a}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
