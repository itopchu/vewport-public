import { cn } from '@/lib/utils';
import { SectionHead } from '../SectionHead';
import { GuideCard } from './GuideCard';
import {
  DOCS_ARTICLES,
  localizedGuideTitle,
  type DocsGroupId,
} from '@/content/user-guide/registry';
import type { Locale } from '@/lib/i18n';

interface GuideGroupProps {
  locale: Locale;
  /** Which registry group to render (filters `DOCS_ARTICLES`). */
  groupId: DocsGroupId;
  /** Localized group label (i18n `docs.index.groups[groupId]`). */
  title: string;
  className?: string;
}

/**
 * One guide group on the docs index: a left-aligned {@link SectionHead} followed
 * by a grid of interactive {@link GuideCard} links — one per article in the
 * group, in registry order. `GuideCard` is shared with the flat filtered view
 * in `DocsSearch` so the two surfaces never drift into duplicated markup.
 * Renders nothing when the group has no articles.
 */
export function GuideGroup({
  locale,
  groupId,
  title,
  className,
}: GuideGroupProps): JSX.Element | null {
  const articles = DOCS_ARTICLES.filter((a) => a.group === groupId);
  if (articles.length === 0) {
    return null;
  }

  return (
    <section className={cn(className)}>
      <SectionHead title={title} />
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
        {articles.map((article) => (
          <GuideCard
            key={article.slug}
            locale={locale}
            article={article}
            title={localizedGuideTitle(locale, article.slug)}
          />
        ))}
      </div>
    </section>
  );
}
