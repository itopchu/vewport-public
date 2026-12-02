import type { Metadata } from 'next';
import Link from 'next/link';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { JsonLd } from '@/components/seo/JsonLd';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { localizedHref, type Locale } from '@/lib/i18n';
import { breadcrumbJsonLd, itemListJsonLd } from '@/lib/seo/jsonld';
import { COMPARISONS } from '@/content/comparisons/registry';

/** /compare — hub listing every competitor comparison. */
export function comparisonsIndexMetadata(locale: Locale): Metadata {
  const title = 'Vewport compared — honest digital-signage comparisons';
  const description =
    'How Vewport compares to other digital-signage platforms: flat per-workspace pricing, any-browser playback, and EU hosting by default. Honest, dated comparisons.';
  const url = `${siteConfig.url}/${locale}/compare`;
  return {
    title,
    description,
    alternates: pageAlternates(locale, '/compare'),
    openGraph: { title, description, url, type: 'website', locale },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export function ComparisonsIndexBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <>
      <JsonLd
        id="compare-index"
        data={[
          breadcrumbJsonLd(locale, [
            { label: siteConfig.name, path: '/' },
            { label: 'Compare', path: '/compare' },
          ]),
          itemListJsonLd(
            COMPARISONS.map((c) => ({
              name: `${siteConfig.name} vs ${c.competitor}`,
              description: c.metaDescription,
            })),
          ),
        ]}
      />
      <Header locale={locale} />
      <main id="main">
        <section className="bg-aurora">
          <div className="mx-auto max-w-3xl px-4 pb-12 pt-14 text-center sm:px-6 sm:pt-20 lg:px-8">
            <p className="eyebrow">Compare</p>
            <h1 className="mt-4 font-display text-4xl font-semibold leading-[1.1] tracking-tight text-ink-1 sm:text-5xl">
              How Vewport compares
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-ink-2 sm:text-lg">
              Honest, dated comparisons with the signage platforms people weigh us
              against. We name where each may suit you better — no one-sided tables.
            </p>
          </div>
        </section>
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-14 sm:px-6 lg:px-8">
            <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {COMPARISONS.map((c) => (
                <li key={c.slug}>
                  <Link
                    href={localizedHref(locale, `/compare/${c.slug}`)}
                    className="block h-full rounded-xl border border-line bg-bg-inset p-6 transition-colors hover:border-line-strong hover:bg-bg-subtle"
                  >
                    <span className="font-display text-lg font-semibold text-ink-1">
                      {siteConfig.name} vs {c.competitor}
                    </span>
                    <span className="mt-2 block text-sm leading-relaxed text-ink-3">
                      {c.metaDescription}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
