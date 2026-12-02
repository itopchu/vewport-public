#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * scaffold-locale-pages.mjs
 *
 * Generate concrete per-locale App-Router page files from a single
 * canonical implementation in `src/routes/`.
 *
 * Why: Next.js 15 issue #55785 emits a synthetic Pages-Router
 * `/_error` shim whenever ANY dynamic root segment (`[locale]`) exists.
 * That shim imports `<Html>` from `next/document` and crashes `next
 * build` on prerender. Removing the dynamic root segment removes the
 * trigger — every page lives at a concrete locale prefix
 * (`app/en/...`, `app/nl/...`, ...) and the canonical body is shared
 * via a single import per route.
 *
 * Re-run any time `LOCALES` or `ROUTES` changes. Idempotent.
 *
 * Usage: node scripts/scaffold-locale-pages.mjs
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(__dirname, '..', 'src', 'app');

// Keep in lockstep with src/lib/i18n/config.ts. The order also drives
// where the layout/page files emit so a `grep` of generated files
// reflects the canonical locale order.
const LOCALES = ['en', 'nl', 'de', 'fr', 'es', 'it', 'pt', 'pl', 'ru', 'tr'];

/**
 * @typedef {Object} RouteSpec
 * @property {string} path       — URL path under the locale (e.g. '' for home, 'about', 'use-cases/office')
 * @property {string} module     — Path under @/routes/ (e.g. 'home', 'about', 'use-cases/office')
 * @property {string} bodySymbol — Named export of the page-body component
 * @property {string} metaSymbol — Named export of the metadata factory
 */

/** @type {RouteSpec[]} */
const ROUTES = [
  { path: '',                  module: 'home',              bodySymbol: 'HomePageBody',           metaSymbol: 'homeMetadata' },
  { path: 'about',             module: 'about',             bodySymbol: 'AboutPageBody',          metaSymbol: 'aboutMetadata' },
  { path: 'docs',              module: 'docs',              bodySymbol: 'DocsIndexBody',          metaSymbol: 'docsMetadata' },
  { path: 'glossary',          module: 'glossary',          bodySymbol: 'GlossaryPageBody',       metaSymbol: 'glossaryMetadata' },
  { path: 'blog',              module: 'blog',              bodySymbol: 'BlogIndexBody',          metaSymbol: 'blogMetadata' },
  { path: 'roi-calculator',    module: 'roi-calculator',    bodySymbol: 'RoiCalculatorBody',      metaSymbol: 'roiCalculatorMetadata' },
  { path: 'pricing',           module: 'pricing',           bodySymbol: 'PricingPageBody',        metaSymbol: 'pricingMetadata' },
  { path: 'features',          module: 'features',          bodySymbol: 'FeaturesPageBody',       metaSymbol: 'featuresMetadata' },
  { path: 'contact',           module: 'contact',           bodySymbol: 'ContactPageBody',        metaSymbol: 'contactMetadata' },
  { path: 'customers',         module: 'customers',         bodySymbol: 'CustomersPageBody',      metaSymbol: 'customersMetadata' },
  { path: 'changelog',         module: 'changelog',         bodySymbol: 'ChangelogPageBody',      metaSymbol: 'changelogMetadata' },
  { path: 'privacy',           module: 'privacy',           bodySymbol: 'PrivacyPageBody',        metaSymbol: 'privacyMetadata' },
  { path: 'cookie-policy',     module: 'cookie-policy',     bodySymbol: 'CookiePolicyPageBody',   metaSymbol: 'cookiePolicyMetadata' },
  { path: 'security',          module: 'security',          bodySymbol: 'SecurityPageBody',       metaSymbol: 'securityMetadata' },
  { path: 'terms',             module: 'terms',             bodySymbol: 'TermsPageBody',          metaSymbol: 'termsMetadata' },
  { path: 'use-cases/office',      module: 'use-cases/office',      bodySymbol: 'OfficeUseCaseBody',      metaSymbol: 'officeMetadata' },
  { path: 'use-cases/restaurants', module: 'use-cases/restaurants', bodySymbol: 'RestaurantsUseCaseBody', metaSymbol: 'restaurantsMetadata' },
  { path: 'use-cases/retail',      module: 'use-cases/retail',      bodySymbol: 'RetailUseCaseBody',      metaSymbol: 'retailMetadata' },
  { path: 'use-cases/gyms',        module: 'use-cases/gyms',        bodySymbol: 'GymsUseCaseBody',        metaSymbol: 'gymsMetadata' },
  { path: 'use-cases/healthcare',  module: 'use-cases/healthcare',  bodySymbol: 'HealthcareUseCaseBody',  metaSymbol: 'healthcareMetadata' },
  { path: 'use-cases/education',   module: 'use-cases/education',   bodySymbol: 'EducationUseCaseBody',   metaSymbol: 'educationMetadata' },
  { path: 'use-cases/hospitality', module: 'use-cases/hospitality', bodySymbol: 'HospitalityUseCaseBody', metaSymbol: 'hospitalityMetadata' },
  { path: 'compare',               module: 'comparisons/index',       bodySymbol: 'ComparisonsIndexBody',   metaSymbol: 'comparisonsIndexMetadata' },
  { path: 'compare/yodeck',        module: 'comparisons/yodeck',      bodySymbol: 'YodeckComparisonBody',   metaSymbol: 'yodeckMetadata' },
  { path: 'compare/screencloud',   module: 'comparisons/screencloud', bodySymbol: 'ScreencloudComparisonBody', metaSymbol: 'screencloudMetadata' },
  { path: 'compare/optisigns',     module: 'comparisons/optisigns',   bodySymbol: 'OptisignsComparisonBody', metaSymbol: 'optisignsMetadata' },
  { path: 'compare/rise-vision',   module: 'comparisons/rise-vision', bodySymbol: 'RiseVisionComparisonBody', metaSymbol: 'riseVisionMetadata' },
  { path: 'compare/novisign',      module: 'comparisons/novisign',    bodySymbol: 'NoviSignComparisonBody',   metaSymbol: 'noviSignMetadata' },
  { path: 'compare/telemetrytv',   module: 'comparisons/telemetrytv', bodySymbol: 'TelemetryTvComparisonBody', metaSymbol: 'telemetryTvMetadata' },
  { path: 'compare/pickcel',       module: 'comparisons/pickcel',     bodySymbol: 'PickcelComparisonBody',    metaSymbol: 'pickcelMetadata' },
  { path: 'compare/xibo',          module: 'comparisons/xibo',        bodySymbol: 'XiboComparisonBody',       metaSymbol: 'xiboMetadata' },
  { path: 'compare/raydiant',      module: 'comparisons/raydiant',    bodySymbol: 'RaydiantComparisonBody',   metaSymbol: 'raydiantMetadata' },
  { path: 'solutions/eu-hosted-gdpr-digital-signage',   module: 'solutions/eu-gdpr',           bodySymbol: 'EuGdprSolutionBody',          metaSymbol: 'euGdprMetadata' },
  { path: 'solutions/digital-signage-offline-playback', module: 'solutions/offline-playback',  bodySymbol: 'OfflinePlaybackSolutionBody', metaSymbol: 'offlinePlaybackMetadata' },
  { path: 'solutions/flat-pricing-digital-signage',     module: 'solutions/flat-pricing',      bodySymbol: 'FlatPricingSolutionBody',     metaSymbol: 'flatPricingMetadata' },
  { path: 'solutions/ai-digital-signage-bring-your-own-ai', module: 'solutions/ai-byo',        bodySymbol: 'AiByoSolutionBody',           metaSymbol: 'aiByoMetadata' },
];

const HEADER_COMMENT = [
  '// AUTO-GENERATED by scripts/scaffold-locale-pages.mjs.',
  '// Do NOT edit by hand — re-run the script to regenerate.',
  '// Canonical implementation lives in src/routes/.',
  '',
].join('\n');

function pageContents(route, locale) {
  return [
    HEADER_COMMENT,
    `import type { Metadata } from 'next';`,
    `import { ${route.bodySymbol}, ${route.metaSymbol} } from '@/routes/${route.module}';`,
    ``,
    `export function generateMetadata(): Metadata {`,
    `  return ${route.metaSymbol}('${locale}');`,
    `}`,
    ``,
    `export default function Page(): JSX.Element {`,
    `  return <${route.bodySymbol} locale="${locale}" />;`,
    `}`,
    ``,
  ].join('\n');
}

/**
 * The docs article route is a NESTED dynamic `[slug]` under a concrete locale
 * segment. It needs its own template because the body + metadata take the
 * async `params.slug` (the standard `pageContents` template takes none).
 *
 * The nested `[slug]` does NOT trigger Next #55785 (that bug is specific to a
 * dynamic ROOT segment; it's actually fixed by `NODE_ENV=production` in the
 * Dockerfile build stage, unrelated to `dynamic`). This route renders `ƒ`
 * (dynamic) on its own regardless of any `dynamic` export: the root layout's
 * `await headers()` (for the WCAG `<html lang>` tag, see `src/app/layout.tsx`)
 * already forces every route in the tree dynamic. Do NOT add
 * `generateStaticParams` here — that would attempt prerender and reintroduce
 * the `/500` `<Html>` crash.
 */
function docsArticlePageContents(locale) {
  return [
    HEADER_COMMENT,
    `import type { Metadata } from 'next';`,
    `import { DocsArticleBody, docsArticleMetadata } from '@/routes/docs-article';`,
    ``,
    `interface PageProps { params: Promise<{ slug: string }> }`,
    ``,
    `export async function generateMetadata({ params }: PageProps): Promise<Metadata> {`,
    `  const { slug } = await params;`,
    `  return docsArticleMetadata('${locale}', slug);`,
    `}`,
    ``,
    `export default async function Page({ params }: PageProps): Promise<JSX.Element> {`,
    `  const { slug } = await params;`,
    `  // DocsArticleBody is an async server component — call it directly rather`,
    `  // than as a JSX element (React 18 types reject a Promise-returning`,
    `  // component used as <JSX/>).`,
    `  return DocsArticleBody({ locale: '${locale}', slug });`,
    `}`,
    ``,
  ].join('\n');
}

/**
 * The blog article route is a NESTED dynamic `[slug]` under a concrete locale
 * segment — identical mechanics to the docs article route (see above): it
 * renders `ƒ` (dynamic) because the root layout's `headers()` call already
 * forces the whole tree dynamic, not because of any `dynamic` export here.
 * Do NOT add `generateStaticParams` (that reintroduces the Next #55785
 * `/500` `<Html>` prerender crash).
 */
function blogArticlePageContents(locale) {
  return [
    HEADER_COMMENT,
    `import type { Metadata } from 'next';`,
    `import { BlogArticleBody, blogArticleMetadata } from '@/routes/blog-article';`,
    ``,
    `interface PageProps { params: Promise<{ slug: string }> }`,
    ``,
    `export async function generateMetadata({ params }: PageProps): Promise<Metadata> {`,
    `  const { slug } = await params;`,
    `  return blogArticleMetadata('${locale}', slug);`,
    `}`,
    ``,
    `export default async function Page({ params }: PageProps): Promise<JSX.Element> {`,
    `  const { slug } = await params;`,
    `  // BlogArticleBody is an async server component — call it directly rather`,
    `  // than as a JSX element (React 18 types reject a Promise-returning`,
    `  // component used as <JSX/>).`,
    `  return BlogArticleBody({ locale: '${locale}', slug });`,
    `}`,
    ``,
  ].join('\n');
}

function layoutContents(locale) {
  return [
    HEADER_COMMENT,
    `import type { Metadata } from 'next';`,
    `import { LocaleLayoutBody, localeLayoutMetadata } from '@/routes/_layout';`,
    ``,
    `// Viewport lives in the ROOT layout only. Re-exporting here triggers`,
    `// a Next.js viewport-merge bug during prerender (TypeError: Cannot`,
    `// read properties of undefined / 'length' on __next_viewport_boundary__).`,
    ``,
    `export function generateMetadata(): Metadata {`,
    `  return localeLayoutMetadata('${locale}');`,
    `}`,
    ``,
    `export default function Layout({ children }: { children: React.ReactNode }): JSX.Element {`,
    `  return <LocaleLayoutBody locale="${locale}">{children}</LocaleLayoutBody>;`,
    `}`,
    ``,
  ].join('\n');
}

function notFoundContents(locale) {
  return [
    HEADER_COMMENT,
    `import { LocaleNotFoundBody } from '@/routes/not-found';`,
    ``,
    `export default function NotFound(): JSX.Element {`,
    `  return <LocaleNotFoundBody locale="${locale}" />;`,
    `}`,
    ``,
  ].join('\n');
}

function ogImageContents() {
  return [
    HEADER_COMMENT,
    `import { sharedAlt, sharedContentType, sharedOpengraphImage, sharedSize } from '@/routes/opengraph-image';`,
    ``,
    `export const contentType = sharedContentType;`,
    `export const size = sharedSize;`,
    `export const alt = sharedAlt;`,
    ``,
    `export default async function Image() {`,
    `  return sharedOpengraphImage();`,
    `}`,
    ``,
  ].join('\n');
}

function emit(filePath, contents) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, contents, 'utf8');
  console.log('  ' + filePath.replace(APP_DIR, 'src/app').replace(/\\/g, '/'));
}

let count = 0;
for (const locale of LOCALES) {
  console.log('Locale: ' + locale);
  // Layout + locale-scoped not-found + OG image (one each per locale).
  emit(join(APP_DIR, locale, 'layout.tsx'), layoutContents(locale));
  emit(join(APP_DIR, locale, 'not-found.tsx'), notFoundContents(locale));
  emit(join(APP_DIR, locale, 'opengraph-image.tsx'), ogImageContents());
  count += 3;
  for (const route of ROUTES) {
    const dir = route.path === '' ? locale : join(locale, route.path);
    emit(join(APP_DIR, dir, 'page.tsx'), pageContents(route, locale));
    count += 1;
  }
  // Docs article — nested dynamic [slug] under the concrete locale segment.
  emit(join(APP_DIR, locale, 'docs', '[slug]', 'page.tsx'), docsArticlePageContents(locale));
  count += 1;
  // Blog article — nested dynamic [slug] under the concrete locale segment.
  emit(join(APP_DIR, locale, 'blog', '[slug]', 'page.tsx'), blogArticlePageContents(locale));
  count += 1;
}

console.log('\nGenerated ' + count + ' files across ' + LOCALES.length + ' locales × ' + ROUTES.length + ' routes.');
