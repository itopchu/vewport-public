import type { Metadata } from 'next';
import { CtaBand } from '@/components/CtaBand';
import { Footer } from '@/components/Footer';
import { Header } from '@/components/Header';
// v3 "clean, type-led" redesign sections (branch feat/marketing-redesign-v2).
// The shared shell (Header/Footer/CtaBand) and all SEO/metadata are reused.
import { HomeHero } from '@/components/v3/home/HomeHero';
import { HomeProblem } from '@/components/v3/home/HomeProblem';
import { HomeHowItWorks } from '@/components/v3/home/HomeHowItWorks';
import { PipelineDiagram } from '@/components/v3/home/PipelineDiagram';
import { HomeBento } from '@/components/v3/home/HomeBento';
import { HomePricingTeaser } from '@/components/v3/home/HomePricingTeaser';
import { HomeFacts } from '@/components/v3/home/HomeFacts';
import { HomeTrust } from '@/components/v3/home/HomeTrust';
import { HomeDevices } from '@/components/v3/home/HomeDevices';
import { HomeFaq } from '@/components/v3/home/HomeFaq';
import { JsonLd } from '@/components/seo/JsonLd';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { getMessages } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n/config';
import {
  breadcrumbJsonLd,
  faqPageJsonLd,
  howToJsonLd,
  softwareApplicationJsonLd,
} from '@/lib/seo/jsonld';

export function homeMetadata(locale: Locale): Metadata {
  const t = getMessages(locale).home.hero;
  return {
    // Explicit <meta name="description"> for SEO — the hero subtitle is
    // the page's strongest one-line summary. Set here (not just inherited
    // from the root layout) so each locale ships its own translated tag.
    title: t.title,
    description: t.subtitle,
    alternates: pageAlternates(locale, '/'),
    openGraph: {
      title: t.title,
      description: t.subtitle,
      url: `${siteConfig.url}/${locale}`,
      type: 'website',
      locale,
    },
    twitter: {
      card: 'summary_large_image',
      title: t.title,
      description: t.subtitle,
    },
  };
}

export function HomePageBody({ locale }: { locale: Locale }): JSX.Element {
  const messages = getMessages(locale);
  return (
    <>
      <JsonLd
        id="home-jsonld"
        data={[
          breadcrumbJsonLd(locale, [{ label: siteConfig.name, path: '/' }]),
          softwareApplicationJsonLd(locale),
          // Same messages that drive the visible <HomeHowItWorks> section
          // below, so the HowTo steps the engines lift are present on the page
          // and never drift from it (Google requires visible HowTo steps).
          howToJsonLd(
            messages.home.howItWorks.heading,
            messages.home.howItWorks.steps.map((step) => ({
              name: step.title,
              text: step.copy,
            })),
          ),
          faqPageJsonLd(messages.home.faq.items),
        ]}
      />
      <Header locale={locale} />
      <main id="main">
        <HomeHero locale={locale} />
        <HomeProblem locale={locale} />
        <HomeHowItWorks locale={locale} />
        <PipelineDiagram locale={locale} />
        <HomeBento locale={locale} />
        <HomePricingTeaser locale={locale} />
        <HomeTrust locale={locale} />
        <HomeDevices locale={locale} />
        <HomeFaq locale={locale} />
        {/* Recency slot: the strongest proof beat (verifiable facts, not a
            fabricated logo wall) goes last, right before the final CTA —
            moved here from position 4 of 8 (Phase 7, ADR 194). */}
        <HomeFacts locale={locale} />
        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
