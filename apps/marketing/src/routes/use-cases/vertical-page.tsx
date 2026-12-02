import type { Metadata } from 'next';
import { LandingPageBody, landingMetadata } from '@/routes/landing-page';
import { getVertical } from '@/content/verticals/registry';
import type { Locale } from '@/lib/i18n/config';

/**
 * /use-cases/<slug> vertical landing pages. A thin wrapper over the shared
 * `LandingPageBody` (Rule 14 — one renderer, reused; never a per-section fork).
 * A new vertical is a `verticals/registry` row + a one-line route wrapper +
 * a scaffold/sitemap entry. The `Vertical` shape is a structural superset of
 * `LandingEntry`, so the registry feeds the renderer directly.
 */

export function verticalMetadata(locale: Locale, slug: string): Metadata {
  return landingMetadata(locale, `/use-cases/${slug}`, getVertical(slug));
}

interface VerticalPageBodyProps {
  locale: Locale;
  slug: string;
}

export function VerticalPageBody({ locale, slug }: VerticalPageBodyProps): JSX.Element {
  return (
    <LandingPageBody
      locale={locale}
      path={`/use-cases/${slug}`}
      entry={getVertical(slug)}
      breadcrumb={{ parentLabel: 'Use cases', parentPath: '/customers' }}
      jsonLdId={`vertical-${slug}`}
    />
  );
}
