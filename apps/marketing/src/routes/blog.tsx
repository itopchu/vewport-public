import type { Metadata } from 'next';
import Link from 'next/link';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { Eyebrow } from '@/components/v3/Eyebrow';
import { SpotlightCard } from '@/components/v3/SpotlightCard';
import { JsonLd } from '@/components/seo/JsonLd';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { localizedHref, type Locale } from '@/lib/i18n';
import { breadcrumbJsonLd, itemListJsonLd } from '@/lib/seo/jsonld';
import { postsNewestFirst, type BlogPost } from '@/content/blog/registry';

/**
 * Blog / Resources index — v3 "clean, type-led" redesign. A newest-first grid of
 * SpotlightCard post cards driven entirely by the typed `content/blog/registry`,
 * reusing the v3 atoms + tokens. Copy is inline English for launch (the same
 * convention as the verticals/comparisons routes). Shared shell + SEO/metadata
 * (Breadcrumb + ItemList JSON-LD parity, pageAlternates, i18n) reused unchanged;
 * the ItemList mirrors the visible cards so structured data never drifts. No
 * ScrollReveal, no decorative icons — the pillar badge + date + type carry it.
 */

const BREADCRUMB_LABEL = 'Resources';
const PAGE_TITLE = 'Resources — guides on signage hardware, cost, and operations';
const PAGE_DESCRIPTION =
  'Practical, vendor-neutral guides on choosing digital-signage hardware, cutting signage costs, and running screens — from the team building Vewport.';

const PILLAR_LABELS: Record<BlogPost['pillar'], string> = {
  hardware: 'Hardware',
  cost: 'Cost',
  'how-to': 'How-to',
};

export function blogMetadata(locale: Locale): Metadata {
  const url = `${siteConfig.url}/${locale}/blog`;
  return {
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
    alternates: pageAlternates(locale, '/blog'),
    openGraph: {
      title: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
      url,
      type: 'website',
      locale,
    },
    twitter: {
      card: 'summary_large_image',
      title: PAGE_TITLE,
      description: PAGE_DESCRIPTION,
    },
  };
}

/** Locale-aware, stable date label (e.g. "4 June 2026"). */
function formatPublishedDate(locale: Locale, iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export function BlogIndexBody({ locale }: { locale: Locale }): JSX.Element {
  const posts = postsNewestFirst();

  return (
    <>
      <JsonLd
        id="blog-jsonld"
        data={[
          breadcrumbJsonLd(locale, [
            { label: siteConfig.name, path: '/' },
            { label: BREADCRUMB_LABEL, path: '/blog' },
          ]),
          itemListJsonLd(
            posts.map((p) => ({ name: p.title, description: p.description })),
          ),
        ]}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Hero — the one place bg-aurora is allowed */}
        <section className="bg-aurora">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-20 lg:px-8 lg:py-28">
            <Eyebrow label={BREADCRUMB_LABEL} />
            <h1 className="t-display mt-4 max-w-3xl text-ink-1">
              Signage know-how, minus the sales pitch.
            </h1>
            <p className="t-lead mt-5 max-w-[42rem] text-ink-2">
              Vendor-neutral guides on the questions every operator hits — what
              hardware to buy, where budgets leak, and how to run screens that
              look after themselves.
            </p>
          </div>
        </section>

        {/* Post cards */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8">
            <div className="grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
              {posts.map((post) => (
                <Link
                  key={post.slug}
                  href={localizedHref(locale, `/blog/${post.slug}`)}
                  className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                >
                  <SpotlightCard className="flex h-full flex-col gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="inline-flex items-center rounded-full border border-line-strong bg-bg-raised px-2.5 py-0.5 font-mono text-[0.625rem] uppercase tracking-wider text-accent-fg">
                        {PILLAR_LABELS[post.pillar]}
                      </span>
                      <time
                        dateTime={post.datePublished}
                        className="t-meta text-ink-3"
                      >
                        {formatPublishedDate(locale, post.datePublished)}
                      </time>
                    </div>
                    <h2 className="t-card-title text-ink-1 transition-colors group-hover:text-accent-fg">
                      {post.title}
                    </h2>
                    <p className="text-sm leading-snug text-ink-2">
                      {post.description}
                    </p>
                    <span className="link-underline mt-auto pt-1 text-sm font-medium text-accent-fg">
                      Read the guide
                    </span>
                  </SpotlightCard>
                </Link>
              ))}
            </div>
          </div>
        </section>

        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
