import Link from 'next/link';
import { SpotlightCard } from '../SpotlightCard';
import type { DocsArticle } from '@/content/user-guide/registry';
import { localizedHref, type Locale } from '@/lib/i18n';

interface GuideCardProps {
  locale: Locale;
  article: DocsArticle;
  /** Localized title — callers already resolve this via `localizedGuideTitle`. */
  title: string;
}

/**
 * A single guide link card: the whole card is the link, no decorative icon,
 * no invented affordance copy. Shared by {@link GuideGroup} (grouped index
 * view) and `DocsSearch` (flat filtered-results view) so the two surfaces
 * never drift into duplicated markup.
 */
export function GuideCard({ locale, article, title }: GuideCardProps): JSX.Element {
  return (
    <Link
      href={localizedHref(locale, `/docs/${article.slug}`)}
      className="group block min-w-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
    >
      <SpotlightCard className="h-full">
        <h3 className="t-card-title text-ink-1 transition-colors group-hover:text-accent-fg">
          {title}
        </h3>
        <p className="mt-2.5 text-sm leading-snug text-ink-2">{article.summary}</p>
      </SpotlightCard>
    </Link>
  );
}
