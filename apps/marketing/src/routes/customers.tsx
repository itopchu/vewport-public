import type { Metadata } from 'next';
import { siteConfig } from '@/lib/site-config';
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { JsonLd } from '@/components/seo/JsonLd';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import type { Locale } from '@/lib/i18n/config';
import { breadcrumbJsonLd } from '@/lib/seo/jsonld';
// v3 "clean, type-led" redesign body. Shared shell + SEO/metadata reused
// unchanged. The lucide vertical icons are dropped — the vertical name + its
// short line carry each card. The early-access offer leads as the single
// emphasis Panel. This route owns the verticals data array.
import { SectionHead } from '@/components/v3/SectionHead';
import { Eyebrow } from '@/components/v3/Eyebrow';
import { buttonVariants } from '@/components/v3/button-variants';
import {
  VerticalGrid,
  type Vertical,
} from '@/components/v3/customers/VerticalGrid';
import { EarlyAccessPanel } from '@/components/v3/customers/EarlyAccessPanel';

export function customersMetadata(locale: Locale): Metadata {
  const title = 'Customers — Built for restaurants, retail, offices, schools';
  const description =
    'Who Vewport is built for — restaurants, retail, offices, schools, healthcare, hospitality. Early-access program now open: 50% off the first year for the first ten reference customers.';
  return {
    title,
    description,
    alternates: pageAlternates(locale, '/customers'),
    openGraph: {
      title,
      description,
      url: `${siteConfig.url}/${locale}/customers`,
      type: 'website',
      locale,
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}

const VERTICALS: readonly Vertical[] = [
  {
    title: 'Restaurants & cafés',
    pitch:
      'Daily menus, lunch specials, and a happy-hour countdown — without printing a thing or paying for a per-screen license per location.',
    highlights: [
      'Time-of-day menus (breakfast → lunch → dinner)',
      'One library shared across every location',
      'Runs on a $35 Raspberry Pi behind a cheap TV',
    ],
  },
  {
    title: 'Retail',
    pitch:
      'Promo loops, in-store wayfinding, and product spotlights with the polish of a flagship store on the budget of a regional chain.',
    highlights: [
      'Per-store overrides on a head-office playlist',
      'Schedule promos to flip at midnight on launch day',
      'Proof-of-play log proves what played, when, where',
    ],
  },
  {
    title: 'Office reception',
    pitch:
      'A welcome screen that knows who is coming in today, plus the meeting-room rolldown — without a per-conference-room SaaS bill.',
    highlights: [
      'Reception greeter + meeting-room board on one platform',
      'Two-factor authentication and verified domains on every plan',
      'Unattended for weeks; recovers itself if the network blips',
    ],
  },
  {
    title: 'Schools & campuses',
    pitch:
      'Hallway boards, cafeteria menus, lab safety reminders, and the bell schedule — managed by IT, edited by the people closest to the content.',
    highlights: [
      'Editor role for teachers; admin role for IT',
      'Recurring schedules align to terms and bell times',
      'Non-profit discount available — talk to sales',
    ],
  },
  {
    title: 'Healthcare',
    pitch:
      'Wait-time displays, wayfinding, and patient education in waiting rooms. Compliance-friendly with a proof-of-play log of what each screen showed.',
    highlights: [
      'Proof-of-play + preview recordings retained up to 30 days',
      'Recordings prove screens never showed PHI',
      'Self-host with the Odoo distribution if cloud is off-limits',
    ],
  },
  {
    title: 'Hospitality',
    pitch:
      'Lobby reels, event schedules, restaurant menus, and pool-area signs that all live in one workspace — manageable by the front-desk team.',
    highlights: [
      'Brand-consistent templates per property',
      'Per-location overrides without losing the shared library',
      'Runs on the existing TV in every room — no proprietary box',
    ],
  },
];

const REFERENCE_CTA_MAILTO = 'mailto:hello@vewport.com?subject=Early%20access';

export function CustomersPageBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <>
      <JsonLd
        id="customers-jsonld"
        data={breadcrumbJsonLd(locale, [
          { label: siteConfig.name, path: '/' },
          { label: 'Customers', path: '/customers' },
        ])}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Hero — centered headline over the aurora backdrop */}
        <section className="bg-aurora">
          <div className="mx-auto max-w-screen px-4 pb-10 pt-14 sm:px-6 sm:pt-24 lg:px-8 lg:pb-16">
            <div className="mx-auto flex max-w-2xl flex-col items-center text-center">
              <Eyebrow label="Early-access program — now open" />
              <h1 className="t-display mt-4 text-ink-1">
                Built for the teams that actually run the screens.
              </h1>
              <p className="t-lead mt-5 max-w-xl text-ink-2">
                Vewport is onboarding its first reference customers right now.
                Ship a public case study with us in your first 90 days and lock
                in <strong>50% off your first year</strong> — available to the
                first ten teams that sign on.
              </p>
            </div>
          </div>
        </section>

        {/* Early-access offer — the single emphasis Panel, leads the body */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-14 lg:px-8 lg:py-20">
            <div className="mx-auto max-w-3xl">
              <EarlyAccessPanel mailto={REFERENCE_CTA_MAILTO} />
            </div>
          </div>
        </section>

        {/* Verticals — type-led SpotlightCard grid, no icons */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-14 lg:px-8 lg:py-20">
            <SectionHead
              eyebrow="Where Vewport fits"
              title="Where Vewport fits today."
              lead="Six categories we’ve scoped the product around. Yours isn’t here? It probably still fits — talk to us."
            />
            <div className="mt-8 lg:mt-16">
              <VerticalGrid verticals={VERTICALS} />
            </div>
          </div>
        </section>

        {/* Closing CTA — keeps the early-access door open at the bottom */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-14 lg:px-8 lg:py-20">
            <div className="mx-auto flex max-w-xl flex-col items-center text-center">
              <h2 className="t-h2 text-ink-1">Want to be one of the first ten?</h2>
              <p className="t-lead mt-4 text-ink-2">
                Drop us a note with what you’d use Vewport for — we reply to
                every email personally during early access.
              </p>
              <div className="mt-7 flex justify-center">
                <a
                  href={REFERENCE_CTA_MAILTO}
                  className={buttonVariants({ variant: 'primary', size: 'lg' })}
                >
                  Be a reference customer
                </a>
              </div>
            </div>
          </div>
        </section>

        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
