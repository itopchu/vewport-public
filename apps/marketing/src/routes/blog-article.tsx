import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { Markdown, extractHeadings } from '@/components/docs/Markdown';
import { JsonLd } from '@/components/seo/JsonLd';
import { Panel } from '@/components/v3/Panel';
import { SpotlightCard } from '@/components/v3/SpotlightCard';
import { buttonVariants } from '@/components/v3/button-variants';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { localizedHref, type Locale } from '@/lib/i18n';
import { blogPostingJsonLd, breadcrumbJsonLd } from '@/lib/seo/jsonld';
import {
  getPost,
  isPostSlug,
  postNeighbours,
  postsNewestFirst,
} from '@/content/blog/registry';
import { readPost } from '@/content/blog/posts';

/**
 * Shared renderer for every /blog/<slug> article — v3 "clean, type-led"
 * redesign. Async server component (like DocsArticleBody): reads the markdown
 * for the locale (English fallback), renders it through the shared Markdown
 * component (token prose styles) inside a max-w-prose column with the "On this
 * page" outline + prev/next, and emits Breadcrumb + BlogPosting JSON-LD. Copy is
 * inline English for launch, matching the verticals/comparisons convention. No
 * ScrollReveal, no decorative icons — the meta line + tags carry it.
 */

const BREADCRUMB_LABEL = 'Resources';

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

export async function blogArticleMetadata(
  locale: Locale,
  slug: string,
): Promise<Metadata> {
  if (!isPostSlug(slug)) return { title: BREADCRUMB_LABEL };
  const loaded = await readPost(locale, slug);
  if (loaded === null) return { title: BREADCRUMB_LABEL };
  const post = getPost(slug);
  const url = `${siteConfig.url}/${locale}/blog/${slug}`;
  return {
    title: `${post.title} · ${BREADCRUMB_LABEL}`,
    description: post.description,
    alternates: pageAlternates(locale, `/blog/${slug}`),
    openGraph: {
      title: post.title,
      description: post.description,
      url,
      type: 'article',
      locale: loaded.localeUsed,
      publishedTime: post.datePublished,
      modifiedTime: post.dateModified ?? post.datePublished,
      authors: [post.author],
      tags: post.tags,
    },
    twitter: {
      card: 'summary_large_image',
      title: post.title,
      description: post.description,
    },
  };
}

export async function BlogArticleBody({
  locale,
  slug,
}: {
  locale: Locale;
  slug: string;
}): Promise<JSX.Element> {
  if (!isPostSlug(slug)) notFound();

  const loaded = await readPost(locale, slug);
  if (loaded === null) notFound();

  const post = getPost(slug);
  const headings = extractHeadings(loaded.source);
  const { prev, next } = postNeighbours(slug);
  const fellBack = loaded.localeUsed !== locale;
  const allPosts = postsNewestFirst();

  return (
    <>
      <JsonLd
        id="blog-article-jsonld"
        data={[
          breadcrumbJsonLd(locale, [
            { label: siteConfig.name, path: '/' },
            { label: BREADCRUMB_LABEL, path: '/blog' },
            { label: post.title, path: `/blog/${slug}` },
          ]),
          blogPostingJsonLd(locale, {
            slug,
            title: post.title,
            description: post.description,
            author: post.author,
            datePublished: post.datePublished,
            dateModified: post.dateModified,
          }),
        ]}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Breadcrumb band */}
        <div className="bg-aurora">
          <div className="mx-auto max-w-screen px-4 pt-10 sm:px-6 lg:px-8">
            <nav aria-label="Breadcrumb" className="t-meta text-ink-3">
              <Link
                href={localizedHref(locale, '/blog')}
                className="link-underline transition-colors hover:text-ink-1"
              >
                {BREADCRUMB_LABEL}
              </Link>
              <span aria-hidden className="px-1.5">
                /
              </span>
              <span className="text-ink-2">{post.title}</span>
            </nav>
          </div>
        </div>

        <div className="mx-auto grid max-w-screen gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[16rem_1fr] lg:px-8">
          {/* Sidebar — desktop */}
          <aside className="hidden lg:block">
            <div className="sticky top-24 space-y-8">
              <nav aria-label="All resources">
                <h2 className="eyebrow">All resources</h2>
                <ul className="mt-3 space-y-0.5">
                  {allPosts.map((p) => {
                    const active = p.slug === slug;
                    return (
                      <li key={p.slug}>
                        <Link
                          href={localizedHref(locale, `/blog/${p.slug}`)}
                          aria-current={active ? 'page' : undefined}
                          className={
                            active
                              ? 'block rounded-md bg-accent-soft px-3 py-1.5 text-sm font-medium text-accent-fg'
                              : 'block rounded-md px-3 py-1.5 text-sm text-ink-2 transition-colors hover:bg-bg-elevated hover:text-ink-1'
                          }
                        >
                          {p.title}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </nav>

              {headings.length > 0 ? (
                <nav aria-label="On this page">
                  <h2 className="eyebrow">On this page</h2>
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
            {/* Article meta header */}
            <header className="mb-6">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-ink-3">
                <time dateTime={post.datePublished} className="t-meta">
                  {formatPublishedDate(locale, post.datePublished)}
                </time>
                <span aria-hidden className="h-3 w-px bg-line-strong" />
                <span className="t-meta">{post.author}</span>
              </div>
              {post.tags.length > 0 ? (
                <ul className="mt-3 flex flex-wrap gap-2">
                  {post.tags.map((tag) => (
                    <li
                      key={tag}
                      className="rounded-full border border-line bg-bg-inset px-2.5 py-0.5 font-mono text-[0.625rem] uppercase tracking-wider text-ink-3"
                    >
                      {tag}
                    </li>
                  ))}
                </ul>
              ) : null}
            </header>

            {fellBack ? (
              <p className="mb-6 rounded-md border border-line bg-bg-elevated px-4 py-2.5 text-sm text-ink-2">
                This article is not translated for your language yet, so it is
                shown in English.
              </p>
            ) : null}

            <article
              className="max-w-prose"
              data-slug={slug}
              aria-label={post.title}
            >
              <Markdown source={loaded.source} locale={locale} />
            </article>

            {/* Open-in-app CTA */}
            <Panel
              emphasis
              className="mt-10 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <p className="text-sm text-ink-2">
                Ready to put a screen live? Start free — no credit card.
              </p>
              <Link
                href={siteConfig.links.register()}
                className={buttonVariants({
                  variant: 'primary',
                  className: 'shrink-0',
                })}
              >
                Start free
              </Link>
            </Panel>

            {/* Prev / next */}
            <nav
              aria-label="More resources"
              className="section-seam mt-10 grid grid-cols-1 gap-3 pt-6 sm:grid-cols-2 sm:gap-4"
            >
              {prev ? (
                <Link
                  href={localizedHref(locale, `/blog/${prev.slug}`)}
                  className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                >
                  <SpotlightCard className="flex h-full flex-col gap-1">
                    <span className="t-meta text-ink-3">Newer</span>
                    <span className="text-sm font-medium text-ink-1 transition-colors group-hover:text-accent-fg">
                      {prev.title}
                    </span>
                  </SpotlightCard>
                </Link>
              ) : (
                <span />
              )}
              {next ? (
                <Link
                  href={localizedHref(locale, `/blog/${next.slug}`)}
                  className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                >
                  <SpotlightCard className="flex h-full flex-col items-end gap-1 text-right">
                    <span className="t-meta text-ink-3">Older</span>
                    <span className="text-sm font-medium text-ink-1 transition-colors group-hover:text-accent-fg">
                      {next.title}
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
