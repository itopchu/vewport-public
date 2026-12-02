import type { Metadata } from 'next';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
// v3 "clean, type-led" redesign sections. Shared shell + SEO/metadata reused;
// the FAQ array is the single shared source feeding both the visible FAQ + JSON-LD.
import { PricingHero } from '@/components/v3/pricing/PricingHero';
import { PricingTiers } from '@/components/v3/pricing/PricingTiers';
import { LimitsRail } from '@/components/v3/pricing/LimitsRail';
import { ComparisonMatrix } from '@/components/v3/pricing/ComparisonMatrix';
import { CustomBuilder } from '@/components/v3/pricing/CustomBuilder';
import { PricingFaq } from '@/components/v3/pricing/PricingFaq';
import { JsonLd } from '@/components/seo/JsonLd';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import type { Locale } from '@/lib/i18n/config';
import { TIERS } from '@/lib/pricing';
import { PRICING_FAQS } from '@/lib/pricing-faqs';
import { breadcrumbJsonLd, faqPageJsonLd, productJsonLd } from '@/lib/seo/jsonld';

export function pricingMetadata(locale: Locale): Metadata {
  const title = 'Pricing — Free, Starter €15, Professional €50, Custom from €5';
  const description =
    'Four plans that differ only by screens and storage — every feature is on every plan and team members are unlimited. Free 1 screen, Starter €15/mo, Professional €50/mo, Custom from €5/mo with a live build-your-own calculator. Annual billing — 2 months free.';
  return {
    title,
    description,
    alternates: pageAlternates(locale, '/pricing'),
    openGraph: {
      title,
      description,
      url: `${siteConfig.url}/${locale}/pricing`,
      type: 'website',
      locale,
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export function PricingPageBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <>
      <JsonLd
        id="pricing-jsonld"
        data={[
          breadcrumbJsonLd(locale, [
            { label: siteConfig.name, path: '/' },
            { label: 'Pricing', path: '/pricing' },
          ]),
          faqPageJsonLd(PRICING_FAQS),
          ...TIERS.map((tier) =>
            productJsonLd(locale, {
              id: tier.id,
              name: tier.name,
              description: tier.tagline,
              monthlyPriceEur: tier.monthlyEur,
            }),
          ),
        ]}
      />
      <Header locale={locale} />
      <main id="main">
        <PricingHero />
        <PricingTiers />
        <LimitsRail />
        <ComparisonMatrix />
        <CustomBuilder />
        <PricingFaq />
        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
