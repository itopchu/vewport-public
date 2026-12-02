/**
 * Schema.org JSON-LD builders.
 *
 * Returns plain objects suitable for `JSON.stringify` into a
 * `<script type="application/ld+json">` tag. Crawlers (Google, Bing,
 * AI bots) parse these to ground search results — the visible content
 * on the page MUST stay consistent with what we claim here, otherwise
 * Google penalizes for content↔structured-data parity violations.
 *
 * One source of truth per schema; pages call the builders + drop the
 * result into the JsonLd component.
 */

import { siteConfig } from '@/lib/site-config';
import { TIERS, UNIVERSAL_FEATURES } from '@/lib/pricing';
import { LOCALES, type Locale } from '@/lib/i18n/config';

const BASE = siteConfig.url; // e.g. https://vewport.com

export interface OrganizationProps {
  locale: Locale;
}

export function organizationJsonLd({ locale }: OrganizationProps): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': `${BASE}/#organization`,
    name: siteConfig.name,
    url: `${BASE}/${locale}`,
    logo: `${BASE}/icon.svg`,
    // Populate as off-site entity profiles go live (G2, Capterra, LinkedIn,
    // Crunchbase, Wikidata) — empty is honest until they exist, and the only
    // change needed then is to push their URLs here.
    sameAs: [],
    contactPoint: [
      {
        '@type': 'ContactPoint',
        contactType: 'sales',
        email: 'sales@vewport.com',
        availableLanguage: [...LOCALES],
      },
      {
        '@type': 'ContactPoint',
        contactType: 'customer support',
        email: 'support@vewport.com',
      },
      {
        '@type': 'ContactPoint',
        contactType: 'security',
        email: 'security@vewport.com',
      },
    ],
    description: siteConfig.tagline,
    foundingLocation: {
      '@type': 'Place',
      name: 'European Union',
    },
  };
}

export interface WebSiteProps {
  locale: Locale;
}

export function webSiteJsonLd({ locale }: WebSiteProps): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${BASE}/${locale}/#website`,
    url: `${BASE}/${locale}`,
    name: siteConfig.name,
    inLanguage: locale,
    publisher: { '@id': `${BASE}/#organization` },
  };
}

export interface BreadcrumbItem {
  label: string;
  /** Path under the current locale, e.g. '/pricing' or '/'. */
  path: string;
}

export function breadcrumbJsonLd(
  locale: Locale,
  items: BreadcrumbItem[],
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.label,
      item:
        item.path === '/'
          ? `${BASE}/${locale}`
          : `${BASE}/${locale}${item.path}`,
    })),
  };
}

export interface FaqEntry {
  q: string;
  a: string;
}

export function faqPageJsonLd(items: ReadonlyArray<FaqEntry>): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.a,
      },
    })),
  };
}

export interface ProductOfferProps {
  /** Tier id used as a stable URL anchor and SKU. */
  id: string;
  name: string;
  description: string;
  /**
   * EUR price per month. Use 0 for the Free tier. `null` marks a
   * sales-quoted tier (Enterprise) — no priced Offer is emitted.
   */
  monthlyPriceEur: number | null;
  /** Optional: per-screen extra price in EUR. Surfaced via `additionalProperty`. */
  extraScreenEur?: number | null;
}

export function productJsonLd(
  locale: Locale,
  offer: ProductOfferProps,
): Record<string, unknown> {
  const base = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    '@id': `${BASE}/${locale}/pricing#${offer.id}`,
    name: `${siteConfig.name} ${offer.name}`,
    description: offer.description,
    brand: { '@id': `${BASE}/#organization` },
    sku: `vewport-${offer.id}`,
  };

  // Sales-quoted tier: emit the product without a priced Offer.
  if (offer.monthlyPriceEur === null) {
    return base;
  }

  const price = offer.monthlyPriceEur.toFixed(2);
  // A rolling ~1-year validity clears the Search Console "missing
  // priceValidUntil" warning on the Offer without hand-maintaining a date.
  const priceValidUntil = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  return {
    ...base,
    offers: {
      '@type': 'Offer',
      price,
      priceCurrency: 'EUR',
      priceValidUntil,
      url: `${BASE}/${locale}/pricing#${offer.id}`,
      availability: 'https://schema.org/InStock',
      priceSpecification: {
        '@type': 'UnitPriceSpecification',
        price,
        priceCurrency: 'EUR',
        unitText: 'month',
        billingIncrement: 1,
      },
      ...(offer.extraScreenEur
        ? {
            additionalProperty: {
              '@type': 'PropertyValue',
              name: 'extraScreenEur',
              value: offer.extraScreenEur,
              unitText: 'EUR per screen per month',
            },
          }
        : {}),
    },
  };
}

export interface ArticleProps {
  /** Guide slug — used for the canonical URL + `@id`. */
  slug: string;
  /** Headline (the guide's title). */
  title: string;
  /** Short description (the index summary). */
  description: string;
}

/**
 * TechArticle for a docs guide. `TechArticle` is the schema.org subtype for
 * how-to / product documentation; `inLanguage` reflects the locale actually
 * served so content↔structured-data parity holds even on the English fallback.
 */
export function articleJsonLd(
  locale: Locale,
  article: ArticleProps,
): Record<string, unknown> {
  const url = `${BASE}/${locale}/docs/${article.slug}`;
  return {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    '@id': `${url}#article`,
    headline: article.title,
    description: article.description,
    inLanguage: locale,
    url,
    isPartOf: { '@id': `${BASE}/${locale}/#website` },
    publisher: { '@id': `${BASE}/#organization` },
  };
}

export interface BlogPostingProps {
  /** Post slug — used for the canonical URL + `@id`. */
  slug: string;
  /** Headline (the post's title). */
  title: string;
  /** Short description (the registry summary). */
  description: string;
  /** Display author name. */
  author: string;
  /** ISO publish date, `YYYY-MM-DD`. */
  datePublished: string;
  /** Optional ISO last-modified date, `YYYY-MM-DD`. Defaults to `datePublished`. */
  dateModified?: string;
}

/**
 * BlogPosting for a Resources article. `inLanguage` reflects the locale actually
 * served (so content↔structured-data parity holds even on the English
 * fallback). The author is a Person and the publisher references the
 * Organization `@id`; `mainEntityOfPage` points back at the canonical URL.
 */
export function blogPostingJsonLd(
  locale: Locale,
  post: BlogPostingProps,
): Record<string, unknown> {
  const url = `${BASE}/${locale}/blog/${post.slug}`;
  return {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    '@id': `${url}#article`,
    headline: post.title,
    description: post.description,
    inLanguage: locale,
    url,
    datePublished: post.datePublished,
    dateModified: post.dateModified ?? post.datePublished,
    author: {
      '@type': 'Person',
      name: post.author,
      url: `${BASE}/${locale}/about`,
    },
    isPartOf: { '@id': `${BASE}/${locale}/#website` },
    publisher: { '@id': `${BASE}/#organization` },
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
  };
}

export function itemListJsonLd(
  items: ReadonlyArray<{ name: string; description: string }>,
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      description: item.description,
    })),
  };
}

/**
 * SoftwareApplication — the canonical "this is a product" signal for Google
 * rich results + AI answer engines. Offers are derived from the real pricing
 * `TIERS` (free → Professional) as an AggregateOffer; the Custom tier is
 * unpriced and excluded from the low/high bounds. Deliberately emits NO
 * `aggregateRating` — Vewport is in public beta and we never fabricate reviews.
 */
export function softwareApplicationJsonLd(locale: Locale): Record<string, unknown> {
  const prices = TIERS.map((t) => t.monthlyEur).filter(
    (p): p is number => typeof p === 'number',
  );
  const lowPrice = Math.min(...prices).toFixed(2);
  const highPrice = Math.max(...prices).toFixed(2);
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    '@id': `${BASE}/#software`,
    name: siteConfig.name,
    applicationCategory: 'BusinessApplication',
    applicationSubCategory: 'Digital Signage CMS',
    operatingSystem: 'Web Browser',
    url: `${BASE}/${locale}`,
    description: siteConfig.tagline,
    inLanguage: [...LOCALES],
    softwareVersion: 'Public beta',
    releaseNotes: `${BASE}/${locale}/changelog`,
    featureList: [...UNIVERSAL_FEATURES],
    publisher: { '@id': `${BASE}/#organization` },
    offers: {
      '@type': 'AggregateOffer',
      priceCurrency: 'EUR',
      lowPrice,
      highPrice,
      offerCount: TIERS.length,
      url: `${BASE}/${locale}/pricing`,
    },
  };
}

export interface HowToStep {
  name: string;
  text: string;
}

/**
 * HowTo — a step-by-step the AI engines can lift verbatim (e.g. the home
 * "Pair → Design → Schedule" strip or the getting-started guide). The visible
 * steps on the page MUST match these (content↔structured-data parity).
 */
export function howToJsonLd(
  name: string,
  steps: ReadonlyArray<HowToStep>,
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'HowTo',
    name,
    step: steps.map((s, i) => ({
      '@type': 'HowToStep',
      position: i + 1,
      name: s.name,
      text: s.text,
    })),
  };
}

export interface DefinedTermEntry {
  /** Stable anchor id / @id fragment. */
  id: string;
  term: string;
  definition: string;
}

/**
 * DefinedTermSet — the canonical schema.org type for a glossary. Engines (and
 * Google) read it as a structured set of term→definition pairs; each DefinedTerm
 * gets a stable per-locale `@id` anchor so it can be cited individually. The
 * visible glossary sections MUST match these definitions (content↔structured-data
 * parity), so feed both from the same registry.
 */
export function definedTermSetJsonLd(
  locale: Locale,
  terms: ReadonlyArray<DefinedTermEntry>,
): Record<string, unknown> {
  const setId = `${BASE}/${locale}/glossary#glossary`;
  return {
    '@context': 'https://schema.org',
    '@type': 'DefinedTermSet',
    '@id': setId,
    name: 'Digital signage glossary',
    url: `${BASE}/${locale}/glossary`,
    inLanguage: locale,
    hasDefinedTerm: terms.map((t) => ({
      '@type': 'DefinedTerm',
      '@id': `${BASE}/${locale}/glossary#${t.id}`,
      name: t.term,
      description: t.definition,
      inDefinedTermSet: setId,
    })),
  };
}
