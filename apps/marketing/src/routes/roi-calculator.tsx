import type { Metadata } from 'next';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { JsonLd } from '@/components/seo/JsonLd';
// v3 "clean, type-led" redesign. Shared shell + SEO/metadata (breadcrumb
// JSON-LD parity, pageAlternates, i18n) reused unchanged. The hero is a centered
// SectionHead and the calculator is the v3-skinned component — its math, inputs,
// and every data-testid are identical to production.
import { SectionHead } from '@/components/v3/SectionHead';
import { RoiCalculator } from '@/components/v3/pricing/RoiCalculator';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { type Locale } from '@/lib/i18n';
import { breadcrumbJsonLd } from '@/lib/seo/jsonld';
import { BUILDER_SCREEN_FEE } from '@/lib/pricing';

/**
 * /roi-calculator — an honest cost comparison. The visitor types what they pay
 * for signage today and dials in their screen count; the page shows Vewport's
 * real flat cost (screens × €5) and the monthly + annual savings. No competitor
 * price is ever assumed — the framing is "enter what you pay today". Emits
 * Breadcrumb JSON-LD. Copy is inline English for launch (verticals convention).
 */

const PAGE_TITLE = 'Digital-signage ROI calculator — what flat pricing saves you';
const PAGE_DESCRIPTION =
  'Compare your current signage bill to Vewport. Enter what you pay today and your screen count to see your monthly and annual savings on flat €5-per-screen pricing.';

export function roiCalculatorMetadata(locale: Locale): Metadata {
  const url = `${siteConfig.url}/${locale}/roi-calculator`;
  return {
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
    alternates: pageAlternates(locale, '/roi-calculator'),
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

export function RoiCalculatorBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <>
      <JsonLd
        id="roi-calculator-jsonld"
        data={breadcrumbJsonLd(locale, [
          { label: siteConfig.name, path: '/' },
          { label: 'Pricing', path: '/pricing' },
          { label: 'ROI calculator', path: '/roi-calculator' },
        ])}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Hero — the one place bg-aurora is allowed */}
        <section className="bg-aurora">
          <div className="mx-auto max-w-3xl px-4 pb-12 pt-14 text-center sm:px-6 sm:pt-20 lg:px-8">
            <SectionHead
              align="center"
              eyebrow="ROI calculator"
              title="See what flat pricing saves you."
              lead={
                <>
                  No guesswork and no made-up competitor numbers. Tell us what you
                  pay for signage today and how many screens you run — we&apos;ll
                  show Vewport&apos;s flat cost (€{BUILDER_SCREEN_FEE} per screen,
                  every feature included) and the difference per month and per
                  year.
                </>
              }
            />
          </div>
        </section>

        <RoiCalculator />

        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
