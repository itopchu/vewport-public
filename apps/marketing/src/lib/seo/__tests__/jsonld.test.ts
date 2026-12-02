import { describe, expect, it } from 'vitest';
import {
  breadcrumbJsonLd,
  definedTermSetJsonLd,
  faqPageJsonLd,
  howToJsonLd,
  itemListJsonLd,
  organizationJsonLd,
  productJsonLd,
  softwareApplicationJsonLd,
  webSiteJsonLd,
} from '../jsonld';

const BASE = 'http://localhost:4403'; // matches siteConfig.url default

describe('organizationJsonLd', () => {
  it('emits the canonical Organization shape Google expects', () => {
    const ld = organizationJsonLd({ locale: 'en' });
    expect(ld['@context']).toBe('https://schema.org');
    expect(ld['@type']).toBe('Organization');
    expect(ld['@id']).toBe(`${BASE}/#organization`);
    expect(ld.name).toBe('Vewport');
    expect(ld.url).toBe(`${BASE}/en`);
    expect(ld.logo).toBe(`${BASE}/icon.svg`);
    expect(ld).toHaveProperty('foundingLocation');
  });

  it('switches the url field per locale', () => {
    expect(organizationJsonLd({ locale: 'nl' }).url).toBe(`${BASE}/nl`);
    expect(organizationJsonLd({ locale: 'fr' }).url).toBe(`${BASE}/fr`);
  });

  it('keeps a stable @id across locales so Google merges entities', () => {
    const en = organizationJsonLd({ locale: 'en' });
    const nl = organizationJsonLd({ locale: 'nl' });
    expect(en['@id']).toBe(nl['@id']);
  });
});

describe('webSiteJsonLd', () => {
  it('declares the inLanguage and a stable per-locale @id', () => {
    const ld = webSiteJsonLd({ locale: 'nl' });
    expect(ld['@type']).toBe('WebSite');
    expect(ld.inLanguage).toBe('nl');
    expect(ld['@id']).toBe(`${BASE}/nl/#website`);
    expect(ld.url).toBe(`${BASE}/nl`);
  });

  it('references the Organization @id as publisher', () => {
    const ld = webSiteJsonLd({ locale: 'en' }) as { publisher: { '@id': string } };
    expect(ld.publisher['@id']).toBe(`${BASE}/#organization`);
  });
});

describe('breadcrumbJsonLd', () => {
  it('emits a positional ListItem array', () => {
    const ld = breadcrumbJsonLd('en', [
      { label: 'Home', path: '/' },
      { label: 'Pricing', path: '/pricing' },
    ]) as {
      '@type': string;
      itemListElement: Array<{ '@type': string; position: number; name: string; item: string }>;
    };
    expect(ld['@type']).toBe('BreadcrumbList');
    expect(ld.itemListElement).toHaveLength(2);
    expect(ld.itemListElement[0]?.position).toBe(1);
    expect(ld.itemListElement[1]?.position).toBe(2);
    expect(ld.itemListElement[0]?.item).toBe(`${BASE}/en`);
    expect(ld.itemListElement[1]?.item).toBe(`${BASE}/en/pricing`);
  });

  it('handles the root path as the bare locale URL', () => {
    const ld = breadcrumbJsonLd('nl', [{ label: 'Home', path: '/' }]) as {
      itemListElement: Array<{ item: string }>;
    };
    expect(ld.itemListElement[0]?.item).toBe(`${BASE}/nl`);
  });
});

describe('faqPageJsonLd', () => {
  it('wraps each Q/A in a Question + Answer pair', () => {
    const ld = faqPageJsonLd([
      { q: 'What is it?', a: 'A signage platform.' },
      { q: 'How much?', a: 'Free up to 1 screen.' },
    ]) as {
      '@type': string;
      mainEntity: Array<{
        '@type': string;
        name: string;
        acceptedAnswer: { '@type': string; text: string };
      }>;
    };
    expect(ld['@type']).toBe('FAQPage');
    expect(ld.mainEntity).toHaveLength(2);
    expect(ld.mainEntity[0]?.['@type']).toBe('Question');
    expect(ld.mainEntity[0]?.name).toBe('What is it?');
    expect(ld.mainEntity[0]?.acceptedAnswer['@type']).toBe('Answer');
    expect(ld.mainEntity[0]?.acceptedAnswer.text).toBe('A signage platform.');
  });

  it('handles an empty FAQ list', () => {
    const ld = faqPageJsonLd([]) as { mainEntity: unknown[] };
    expect(ld.mainEntity).toEqual([]);
  });
});

describe('productJsonLd', () => {
  it('renders the Professional tier with a priced EUR offer + extraScreenEur property', () => {
    const ld = productJsonLd('en', {
      id: 'professional',
      name: 'Professional',
      description: 'For multi-location SMB.',
      monthlyPriceEur: 49,
      extraScreenEur: 5,
    }) as {
      '@type': string;
      sku: string;
      offers: {
        price: string;
        priceCurrency: string;
        url: string;
        additionalProperty?: { value: number };
      };
    };
    expect(ld['@type']).toBe('Product');
    expect(ld.sku).toBe('vewport-professional');
    expect(ld.offers.price).toBe('49.00');
    expect(ld.offers.priceCurrency).toBe('EUR');
    expect(ld.offers.url).toBe(`${BASE}/en/pricing#professional`);
    expect(ld.offers.additionalProperty?.value).toBe(5);
  });

  it('omits additionalProperty when extraScreenEur is missing (Free tier)', () => {
    const ld = productJsonLd('en', {
      id: 'free',
      name: 'Free',
      description: 'For trying it on one screen.',
      monthlyPriceEur: 0,
    }) as { offers: Record<string, unknown> };
    expect(ld.offers).not.toHaveProperty('additionalProperty');
    expect(ld.offers.price).toBe('0.00');
  });

  it('omits the priced Offer entirely for a sales-quoted tier (Enterprise)', () => {
    const ld = productJsonLd('en', {
      id: 'enterprise',
      name: 'Enterprise',
      description: 'For mid-market multi-site fleets.',
      monthlyPriceEur: null,
    }) as Record<string, unknown>;
    expect(ld).not.toHaveProperty('offers');
    expect(ld['@type']).toBe('Product');
  });

  it('points at the correct locale-prefixed URL', () => {
    const ld = productJsonLd('nl', {
      id: 'professional',
      name: 'Professional',
      description: '',
      monthlyPriceEur: 49,
    }) as { offers: { url: string } };
    expect(ld.offers.url).toBe(`${BASE}/nl/pricing#professional`);
  });
});

describe('softwareApplicationJsonLd', () => {
  it('emits a SoftwareApplication with a browser OS and an EUR AggregateOffer', () => {
    const ld = softwareApplicationJsonLd('en') as {
      '@type': string;
      operatingSystem: string;
      applicationCategory: string;
      offers: { '@type': string; priceCurrency: string; lowPrice: string; highPrice: string; offerCount: number };
    };
    expect(ld['@type']).toBe('SoftwareApplication');
    expect(ld.operatingSystem).toBe('Web Browser');
    expect(ld.applicationCategory).toBe('BusinessApplication');
    expect(ld.offers['@type']).toBe('AggregateOffer');
    expect(ld.offers.priceCurrency).toBe('EUR');
    // Free tier → 0.00 low; Professional → 50.00 high (from live TIERS).
    expect(ld.offers.lowPrice).toBe('0.00');
    expect(ld.offers.highPrice).toBe('50.00');
    expect(ld.offers.offerCount).toBeGreaterThanOrEqual(3);
  });

  it('never fabricates an aggregateRating (public beta)', () => {
    const ld = softwareApplicationJsonLd('en') as Record<string, unknown>;
    expect(ld).not.toHaveProperty('aggregateRating');
  });
});

describe('howToJsonLd', () => {
  it('emits positional HowToSteps that mirror the visible steps', () => {
    const ld = howToJsonLd('Get your first screen live', [
      { name: 'Pair', text: 'Open the player and enter the 6-character code.' },
      { name: 'Design', text: 'Build a design in the editor.' },
      { name: 'Schedule', text: 'Assign a playlist and a schedule.' },
    ]) as {
      '@type': string;
      step: Array<{ '@type': string; position: number; name: string; text: string }>;
    };
    expect(ld['@type']).toBe('HowTo');
    expect(ld.step).toHaveLength(3);
    expect(ld.step[0]?.position).toBe(1);
    expect(ld.step[2]?.name).toBe('Schedule');
  });
});

describe('itemListJsonLd', () => {
  it('emits positional ListItems', () => {
    const ld = itemListJsonLd([
      { name: 'Designer', description: 'Canvas + templates' },
      { name: 'Schedule', description: 'Time-of-day' },
    ]) as {
      '@type': string;
      itemListElement: Array<{ position: number; name: string; description: string }>;
    };
    expect(ld['@type']).toBe('ItemList');
    expect(ld.itemListElement).toHaveLength(2);
    expect(ld.itemListElement[0]?.position).toBe(1);
    expect(ld.itemListElement[1]?.position).toBe(2);
    expect(ld.itemListElement[0]?.name).toBe('Designer');
  });
});

describe('definedTermSetJsonLd', () => {
  it('emits a DefinedTermSet with per-term DefinedTerm @id anchors', () => {
    const ld = definedTermSetJsonLd('en', [
      { id: 'digital-signage', term: 'Digital signage', definition: 'Screens that update remotely.' },
      { id: 'video-wall', term: 'Video wall', definition: 'A grid of screens as one canvas.' },
    ]) as {
      '@type': string;
      '@id': string;
      hasDefinedTerm: Array<{ '@type': string; '@id': string; name: string; description: string; inDefinedTermSet: string }>;
    };
    expect(ld['@type']).toBe('DefinedTermSet');
    expect(ld['@id']).toBe(`${BASE}/en/glossary#glossary`);
    expect(ld.hasDefinedTerm).toHaveLength(2);
    expect(ld.hasDefinedTerm[0]?.['@type']).toBe('DefinedTerm');
    expect(ld.hasDefinedTerm[0]?.['@id']).toBe(`${BASE}/en/glossary#digital-signage`);
    expect(ld.hasDefinedTerm[1]?.name).toBe('Video wall');
    expect(ld.hasDefinedTerm[0]?.inDefinedTermSet).toBe(`${BASE}/en/glossary#glossary`);
  });
});
