import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { Markdown, extractHeadings } from '@/components/docs/Markdown';
import { JsonLd } from '@/components/seo/JsonLd';
import { Panel } from '@/components/v3/Panel';
import { SpotlightCard } from '@/components/v3/SpotlightCard';
import { buttonVariants } from '@/components/v3/button-variants';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { getMessages, localizedHref, type Locale } from '@/lib/i18n';
import { articleJsonLd, breadcrumbJsonLd } from '@/lib/seo/jsonld';
import {
  isGuideSlug,
  readGuide,
  titleFromMarkdown,
  type GuideSlug,
} from '@/content/user-guide/guides';
import {
  DOCS_ARTICLES,
  getArticle,
  localizedGuideTitle,
  neighbours,
} from '@/content/user-guide/registry';

/**
 * Shared renderer for every /docs/<slug> article — v3 "clean, type-led"
 * redesign. Async server component: reads the guide markdown for the locale
 * (English fallback), renders it through the shared Markdown component (token
 * prose styles) inside a max-w-prose column with the "On this page" outline +
 * prev/next, and emits Breadcrumb + Article JSON-LD. Shared shell + all
 * SEO/metadata + i18n reused unchanged. No ScrollReveal, no decorative icons.
 */

export async function docsArticleMetadata(
  locale: Locale,
  slug: string,
): Promise<Metadata> {
  if (!isGuideSlug(slug) || slug === 'readme') return { title: 'Docs' };
  const guide = await readGuide(locale, slug);
  if (guide === null) return { title: 'Docs' };
  const title = titleFromMarkdown(guide.source, slug);
  const description = getArticle(slug)?.summary ?? title;
  const url = `${siteConfig.url}/${locale}/docs/${slug}`;
  return {
    title: `${title} · Docs`,
    description,
    openGraph: {
      title,
      description,
      url,
      type: 'article',
      locale: guide.localeUsed,
    },
    twitter: { card: 'summary_large_image', title, description },
    alternates: pageAlternates(locale, `/docs/${slug}`),
  };
}

export async function DocsArticleBody({
  locale,
  slug,
}: {
  locale: Locale;
  slug: string;
}): Promise<JSX.Element> {
  // README is the index content, not an article — send it to the docs home.
  if (slug === 'readme') redirect(localizedHref(locale, '/docs'));
  if (!isGuideSlug(slug)) notFound();

  const guide = await readGuide(locale, slug);
  if (guide === null) notFound();

  const t = getMessages(locale).docs;
  const title = titleFromMarkdown(guide.source, slug as GuideSlug);
  const headings = extractHeadings(guide.source);
  const { prev, next } = neighbours(slug);
  const fellBack = guide.localeUsed !== locale;
  const summary = getArticle(slug)?.summary ?? title;

  return (
    <>
      <JsonLd
        id="docs-article-jsonld"
        data={[
          breadcrumbJsonLd(locale, [
            { label: siteConfig.name, path: '/' },
            { label: t.index.breadcrumb, path: '/docs' },
            { label: title, path: `/docs/${slug}` },
          ]),
          articleJsonLd(locale, { slug, title, description: summary }),
        ]}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Breadcrumb band */}
        <div className="bg-aurora">
          <div className="mx-auto max-w-screen px-4 pt-10 sm:px-6 lg:px-8">
            <nav aria-label="Breadcrumb" className="t-meta text-ink-3">
              <Link
                href={localizedHref(locale, '/docs')}
                className="link-underline transition-colors hover:text-ink-1"
              >
                {t.index.breadcrumb}
              </Link>
              <span aria-hidden className="px-1.5">
                /
              </span>
              <span className="text-ink-2">{title}</span>
            </nav>
          </div>
        </div>

        <div className="mx-auto grid max-w-screen gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[16rem_1fr] lg:px-8">
          {/* Sidebar — desktop */}
          <aside className="hidden lg:block">
            <div className="sticky top-24 space-y-8">
              <nav aria-label={t.article.allGuides}>
                <h2 className="eyebrow">{t.article.allGuides}</h2>
                <ul className="mt-3 space-y-0.5">
                  {DOCS_ARTICLES.map((a) => {
                    const active = a.slug === slug;
                    return (
                      <li key={a.slug}>
                        <Link
                          href={localizedHref(locale, `/docs/${a.slug}`)}
                          aria-current={active ? 'page' : undefined}
                          className={
                            active
                              ? 'block rounded-md bg-accent-soft px-3 py-1.5 text-sm font-medium text-accent-fg'
                              : 'block rounded-md px-3 py-1.5 text-sm text-ink-2 transition-colors hover:bg-bg-elevated hover:text-ink-1'
                          }
                        >
                          {localizedGuideTitle(locale, a.slug)}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </nav>

              {headings.length > 0 ? (
                <nav aria-label={t.article.onThisPage}>
                  <h2 className="eyebrow">{t.article.onThisPage}</h2>
                  <ul className="mt-3 space-y-0.5 border-l border-line">
                    {headings.map((h) => (
                      <li key={h.id}>
                        <a
                          href={`#${h.id}`}
                          className={
                            'block py-1 text-sm text-ink-3 transition-colors hover:text-ink-1 ' +
                            (h.level === 3 ? 'pl-6' : 'pl-3')
                          }
                        >
                          {h.text}
                        </a>
                      </li>
                    ))}
                  </ul>
                </nav>
              ) : null}
            </div>
          </aside>

          {/* Article */}
          <div className="min-w-0">
            {/* Mobile guide picker */}
            <Panel as="details" className="mb-6 lg:hidden">
              <summary className="cursor-pointer text-sm font-medium text-ink-1">
                {t.article.allGuides}
              </summary>
              <ul className="mt-3 space-y-0.5">
                {DOCS_ARTICLES.map((a) => (
                  <li key={a.slug}>
                    <Link
                      href={localizedHref(locale, `/docs/${a.slug}`)}
                      aria-current={a.slug === slug ? 'page' : undefined}
                      className={
                        a.slug === slug
                          ? 'block rounded-md bg-accent-soft px-3 py-1.5 text-sm font-medium text-accent-fg'
                          : 'block rounded-md px-3 py-1.5 text-sm text-ink-2 hover:text-ink-1'
                      }
                    >
                      {localizedGuideTitle(locale, a.slug)}
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>

            {fellBack ? (
              <p className="mb-6 rounded-md border border-line bg-bg-elevated px-4 py-2.5 text-sm text-ink-2">
                {t.article.englishNote}
              </p>
            ) : null}

            <article className="max-w-prose" data-slug={slug} aria-label={title}>
              <Markdown source={guide.source} locale={locale} />
            </article>

            {/* Open-in-app CTA */}
            <Panel
              emphasis
              className="mt-10 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <p className="text-sm text-ink-2">{t.article.openAppPrompt}</p>
              <Link
                href={siteConfig.links.register()}
                className={buttonVariants({
                  variant: 'primary',
                  className: 'shrink-0',
                })}
              >
                {t.article.openApp}
              </Link>
            </Panel>

            {/* Prev / next */}
            <nav
              aria-label={t.article.prevNext}
              className="section-seam mt-10 grid grid-cols-1 gap-3 pt-6 sm:grid-cols-2 sm:gap-4"
            >
              {prev ? (
                <Link
                  href={localizedHref(locale, `/docs/${prev.slug}`)}
                  className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                >
                  <SpotlightCard className="flex h-full flex-col gap-1">
                    <span className="t-meta text-ink-3">{t.article.previous}</span>
                    <span className="text-sm font-medium text-ink-1 transition-colors group-hover:text-accent-fg">
                      {localizedGuideTitle(locale, prev.slug)}
                    </span>
                  </SpotlightCard>
                </Link>
              ) : (
                <span />
              )}
              {next ? (
                <Link
                  href={localizedHref(locale, `/docs/${next.slug}`)}
                  className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                >
                  <SpotlightCard className="flex h-full flex-col items-end gap-1 text-right">
                    <span className="t-meta text-ink-3">{t.article.next}</span>
                    <span className="text-sm font-medium text-ink-1 transition-colors group-hover:text-accent-fg">
                      {localizedGuideTitle(locale, next.slug)}
                    </span>
                  </SpotlightCard>
                </Link>
              ) : (
                <span />
              )}
            </nav>
          </div>
        </div>
      </main>
      <Footer locale={locale} />
    </>
  );
}
