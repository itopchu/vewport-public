import type { Metadata } from 'next';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
// v3 "clean, type-led" redesign sections. Shared shell + SEO/metadata (incl.
// FEATURE_GROUPS → ItemList parity) reused unchanged. This route owns the
// section data array and passes it into the data-driven spec rows. No per-section
// icons — the headings + copy carry each feature.
import { FeaturesHero } from '@/components/v3/features/FeaturesHero';
import { FeatureSpecRow } from '@/components/v3/features/FeatureSpecRow';
import { CompatibilityMatrix } from '@/components/v3/features/CompatibilityMatrix';
import { DesignerPreview } from '@/components/v3/features/previews/DesignerPreview';
import { SchedulePreview } from '@/components/v3/features/previews/SchedulePreview';
import { MediaPreview } from '@/components/v3/features/previews/MediaPreview';
import { InsightsPreview } from '@/components/v3/features/previews/InsightsPreview';
import { TeamPreview } from '@/components/v3/features/previews/TeamPreview';
import { JsonLd } from '@/components/seo/JsonLd';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import type { Locale } from '@/lib/i18n/config';
import { breadcrumbJsonLd, itemListJsonLd } from '@/lib/seo/jsonld';

const FEATURE_GROUPS = [
  { name: 'Designer', description: 'Canvas, templates, smart guides, animations, layers, version history.' },
  { name: 'Schedule + Operate', description: 'Time-of-day, day-of-week, recurring rules, fallbacks, screen groups, offline-tolerant playback.' },
  { name: 'Media library', description: 'Drop-zone uploads, tag + search, soft-cap usage warnings, and preview recordings retained up to 30 days.' },
  { name: 'Insights', description: 'Proof-of-play, screen uptime, per-screen analytics, CSV export.' },
  { name: 'Team + integrations', description: 'Roles, OAuth sign-in, API keys, Odoo distribution, Storefront.' },
] as const;

export function featuresMetadata(locale: Locale): Metadata {
  const title = 'Features — Designer, scheduler, media, analytics, integrations';
  const description =
    'A modern designer, recurring schedules, a real media library, analytics, and Odoo + Storefront integrations — in one tool. See what is in Vewport today.';
  return {
    title,
    description,
    alternates: pageAlternates(locale, '/features'),
    openGraph: {
      title,
      description,
      url: `${siteConfig.url}/${locale}/features`,
      type: 'website',
      locale,
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export function FeaturesPageBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <>
      <JsonLd
        id="features-jsonld"
        data={[
          breadcrumbJsonLd(locale, [
            { label: siteConfig.name, path: '/' },
            { label: 'Features', path: '/features' },
          ]),
          itemListJsonLd(FEATURE_GROUPS),
        ]}
      />
      <Header locale={locale} />
      <main id="main">
        <FeaturesHero />

        <FeatureSpecRow
          eyebrow="Designer"
          heading="A canvas your whole team can use."
          intro="Drop in templates, drag elements, snap to guides. Everything saves automatically and version-history is one click away when something breaks."
          bullets={[
            { title: 'Template library', detail: 'Pre-built screens for menus, lobbies, retail, ads, and announcements — pick one and tweak.' },
            { title: 'Smart guides + snapping', detail: 'Aligns to other elements as you drag — your screens look intentional even when nobody is a designer.' },
            { title: 'Reusable components', detail: 'Save a logo, header, or footer once; reuse it across every design. One edit updates them all.' },
            { title: 'Animations on a timeline', detail: 'GSAP-powered. Add fades, slides, and keyframes without writing a line of code.' },
            { title: 'Layers + version history', detail: 'See and reorder every element. Roll back to any prior save in one click.' },
            { title: 'Live preview to a screen', detail: 'Push a draft to a real paired screen for an instant rehearsal — no schedule needed.' },
          ]}
          preview={<DesignerPreview />}
        />

        <FeatureSpecRow
          eyebrow="Schedule + Operate"
          heading="Show the right thing at the right moment."
          intro="A real scheduling engine — recurring rules, fallbacks, and screen groups. Then it runs unattended, even when the network blips."
          bullets={[
            { title: 'Time-of-day + day-of-week', detail: 'Lunch menu 11:30–14:00 weekdays, breakfast 06:00–10:30 weekends — no scripts needed.' },
            { title: 'Recurring + one-off', detail: 'Holiday-week takeovers and event posters live alongside the always-on schedule.' },
            { title: 'Screen groups', detail: 'Bulk-manage fleets of screens — push the same playlist to a whole group, or override per-location. Included on every plan.' },
            { title: 'Pairing in 6 characters', detail: 'Open the player URL on the screen, type a code, and it is online. No app store needed.' },
            { title: 'Offline-tolerant playback', detail: 'Cached schedules keep playing through internet drops; the player resyncs when the network returns.' },
          ]}
          reverse
          preview={<SchedulePreview />}
        />

        <FeatureSpecRow
          eyebrow="Media library"
          heading="One library for every screen, every team."
          intro="Upload once. Tag, search, and reuse across every design. We handle the heavy lifting on video so playback stays smooth on the cheapest hardware."
          bullets={[
            { title: 'Drop-zone uploads', detail: 'Drag images, videos, or whole folders. Bulk-tag on the way in.' },
            { title: 'Tag + search', detail: 'Find anything across thousands of assets. Filter by tag, type, recency, or designer.' },
            { title: 'Storage you can see', detail: 'Live usage with a soft 90% warning. Flat tiers cap your spend; the Custom builder shows the per-GB rate up-front so there are no surprise overage bills.' },
            { title: 'Preview recordings', detail: 'Capture what the screen actually showed — retained up to 30 days for compliance and incident review (plan-dependent retention window).' },
          ]}
          preview={<MediaPreview />}
        />

        <FeatureSpecRow
          eyebrow="Insights"
          heading="Know what played and what your screens are doing."
          intro="Two dashboards — one for content (proof-of-play, analytics) and one for screens (uptime, last-seen, errors). Both export to CSV."
          bullets={[
            { title: 'Proof-of-play', detail: 'Per-asset, per-screen logs of what actually rendered. Useful for ad billing and compliance.' },
            { title: 'Screen uptime', detail: 'Online/offline timeline per screen, including the gaps. Catch a TV that powers off at night.' },
            { title: 'Per-screen analytics', detail: 'Plays today, plays this week, top assets, gap warnings — at a glance.' },
            { title: 'CSV export', detail: 'Every report exports — feed it into your BI tool of choice.' },
          ]}
          reverse
          preview={<InsightsPreview />}
        />

        <FeatureSpecRow
          eyebrow="Team + integrations"
          heading="Built to share — and to plug into what you already run."
          intro="Roles for the people, API + integrations for the systems. Everything is a real surface in the product, not a checkbox on a sales sheet."
          bullets={[
            { title: 'Owner / Admin / Editor / Viewer', detail: 'Four roles, sensible defaults. Editors can change content; viewers can audit; only owners can sign off billing. Team members are unlimited on every plan.' },
            { title: 'Email + OAuth sign-in', detail: 'Email/password on every plan; Google, Microsoft, GitHub, and Odoo OAuth sign-in included on every tier, including Free. No per-seat identity surcharge.' },
            { title: 'Read-access API keys', detail: 'Issue scoped keys per integration — Odoo, Storefront, custom internal tools — without giving away admin.' },
            { title: 'Odoo distribution (upcoming)', detail: 'A first-class Odoo app that will run the whole stack on your own infrastructure as a one-time purchase — in development.' },
            { title: 'Storefront embed', detail: 'Embed playlists or the live preview into a storefront product page without a developer.' },
          ]}
          preview={<TeamPreview />}
        />

        <CompatibilityMatrix locale={locale} />

        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
