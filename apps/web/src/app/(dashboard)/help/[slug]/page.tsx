import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ArrowLeft, ArrowRight, ChevronRight } from 'lucide-react';
import { Markdown } from '@/components/help/markdown';
import {
  GUIDE_SLUGS,
  isGuideSlug,
  readGuide,
  titleFromMarkdown,
} from '@/content/user-guide/guides';
import { getHelpTopic, neighbours } from '@/content/user-guide/help-registry';

/**
 * In-app guide viewer — `/help/<slug>`.
 *
 * Renders a USER-GUIDE markdown doc (bundled under
 * `src/content/user-guide/*.md`) directly inside the dashboard so
 * non-technical operators never leave the app for GitHub. The slug is
 * validated against the {@link GUIDE_SLUGS} allowlist; an unknown slug 404s.
 *
 * Beyond the markdown it adds a breadcrumb (Help / <Category> / <Title>) and
 * prev/next footer links, both driven by the client-safe help registry's
 * reading order, so the viewer is no longer a dead-end.
 *
 * Server component: it reads the markdown on the server and renders it through
 * the self-contained {@link Markdown} renderer (no raw HTML, escaped, tokenised).
 */

interface HelpGuidePageProps {
  // Next.js 15: dynamic route params are async.
  params: Promise<{ slug: string }>;
}

/** Pre-render every known guide at build time. */
export function generateStaticParams(): Array<{ slug: string }> {
  return GUIDE_SLUGS.map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: HelpGuidePageProps): Promise<Metadata> {
  const { slug } = await params;
  if (!isGuideSlug(slug)) return { title: 'Help' };
  const source = await readGuide(slug);
  if (source === null) return { title: 'Help' };
  return { title: `${titleFromMarkdown(source, slug)} · Help` };
}

export default async function HelpGuidePage({
  params,
}: HelpGuidePageProps): Promise<JSX.Element> {
  const { slug } = await params;
  if (!isGuideSlug(slug)) notFound();

  const source = await readGuide(slug);
  if (source === null) notFound();

  const t = await getTranslations('help');
  const title = titleFromMarkdown(source, slug);

  // The registry covers every card slug (not `readme`, which is the index).
  const topic = getHelpTopic(slug);
  const { prev, next } = neighbours(slug);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        href="/help"
        data-testid="help-guide-back"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-[color:var(--text-2)] transition-colors hover:text-[color:var(--text-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        {t('guide.back')}
      </Link>

      {/* Breadcrumb: Help / <Category> / <Title> */}
      <nav
        aria-label={t('guide.breadcrumb')}
        data-testid="help-guide-breadcrumb"
        className="flex flex-wrap items-center gap-1.5 text-xs text-[color:var(--text-3)]"
      >
        <Link
          href="/help"
          className="hover:text-[color:var(--text-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
        >
          {t('page.title')}
        </Link>
        {topic ? (
          <>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            <span>{t(`categories.${topic.category}`)}</span>
          </>
        ) : null}
        <ChevronRight className="h-3.5 w-3.5" aria-hidden />
        <span className="text-[color:var(--text-2)]">{title}</span>
      </nav>

      <article
        data-testid="help-guide-article"
        data-slug={slug}
        aria-label={title}
      >
        <Markdown source={source} />
      </article>

      {/* Prev / next navigation. */}
      {prev || next ? (
        <nav
          aria-label={t('guide.breadcrumb')}
          data-testid="help-guide-nav"
          className="flex flex-col gap-3 border-t border-[color:var(--border-1)] pt-6 sm:flex-row sm:justify-between"
        >
          {prev ? (
            <Link
              href={`/help/${prev.slug}`}
              data-testid="help-guide-prev"
              className="group inline-flex items-center gap-2 rounded-md border border-[color:var(--border-1)] p-3 text-sm transition-colors hover:border-[color:var(--border-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] sm:max-w-[48%]"
            >
              <ArrowLeft
                className="h-4 w-4 shrink-0 text-[color:var(--text-3)] transition-transform group-hover:-translate-x-0.5"
                aria-hidden
              />
              <span className="flex flex-col">
                <span className="text-3xs uppercase tracking-wide text-[color:var(--text-3)]">
                  {t('guide.prev')}
                </span>
                <span className="font-medium text-[color:var(--text-1)]">
                  {t(`topics.${prev.i18nKey}.title`)}
                </span>
              </span>
            </Link>
          ) : (
            <span aria-hidden />
          )}
          {next ? (
            <Link
              href={`/help/${next.slug}`}
              data-testid="help-guide-next"
              className="group inline-flex items-center gap-2 rounded-md border border-[color:var(--border-1)] p-3 text-right text-sm transition-colors hover:border-[color:var(--border-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] sm:ml-auto sm:max-w-[48%]"
            >
              <span className="flex flex-1 flex-col">
                <span className="text-3xs uppercase tracking-wide text-[color:var(--text-3)]">
                  {t('guide.next')}
                </span>
                <span className="font-medium text-[color:var(--text-1)]">
                  {t(`topics.${next.i18nKey}.title`)}
                </span>
              </span>
              <ArrowRight
                className="h-4 w-4 shrink-0 text-[color:var(--text-3)] transition-transform group-hover:translate-x-0.5"
                aria-hidden
              />
            </Link>
          ) : (
            <span aria-hidden />
          )}
        </nav>
      ) : null}
    </div>
  );
}
