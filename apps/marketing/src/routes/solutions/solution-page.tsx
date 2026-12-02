import type { Metadata } from 'next';
import { LandingPageBody, landingMetadata } from '@/routes/landing-page';
import { getSolution } from '@/content/solutions/registry';
import type { Locale } from '@/lib/i18n/config';

/**
 * /solutions/<slug> differentiator landing pages. A thin wrapper over the shared
 * `LandingPageBody` (Rule 14 — the same renderer the verticals use). A new
 * solution is a `solutions/registry` row + a one-line route wrapper + a
 * scaffold/sitemap entry.
 */

export function solutionMetadata(locale: Locale, slug: string): Metadata {
  return landingMetadata(locale, `/solutions/${slug}`, getSolution(slug));
}

interface SolutionPageBodyProps {
  locale: Locale;
  slug: string;
}

export function SolutionPageBody({ locale, slug }: SolutionPageBodyProps): JSX.Element {
  return (
    <LandingPageBody
      locale={locale}
      path={`/solutions/${slug}`}
      entry={getSolution(slug)}
      breadcrumb={{ parentLabel: 'Features', parentPath: '/features' }}
      jsonLdId={`solution-${slug}`}
    />
  );
}
