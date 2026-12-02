import type { Metadata } from 'next';
// v3 "clean, type-led" redesign of /changelog. Shared shell + SEO/metadata
// (pageAlternates + BreadcrumbList JSON-LD parity) reused unchanged. The log
// renders as a clean dated list: each month is a SectionHead, each entry a
// Panel with a bold title + its line — no decorative icons, no ScrollReveal.
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { JsonLd } from '@/components/seo/JsonLd';
import { Eyebrow } from '@/components/v3/Eyebrow';
import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { breadcrumbJsonLd } from '@/lib/seo/jsonld';
import type { Locale } from '@/lib/i18n/config';

export function changelogMetadata(locale: Locale): Metadata {
  const title = 'Vewport changelog';
  const description =
    'What shipped, when. The marketing-site changelog tracks customer-visible product changes.';
  return {
    title,
    description,
    alternates: pageAlternates(locale, '/changelog'),
    openGraph: {
      title,
      description,
      url: `${siteConfig.url}/${locale}/changelog`,
      type: 'website',
      locale,
    },
  };
}

interface ChangelogEntry {
  title: string;
  body: JSX.Element;
}

interface ChangelogMonth {
  month: string;
  entries: readonly ChangelogEntry[];
}

const RELEASES: readonly ChangelogMonth[] = [
  {
    month: 'May 2026',
    entries: [
      {
        title: 'Onboarding tour',
        body: (
          <>
            first-run 5-step walkthrough through Media → Designs → Playlists →
            Screens → Schedules. Re-launchable from Settings or the
            &ldquo;?&rdquo; button in the topbar.
          </>
        ),
      },
      {
        title: 'Designer rulers',
        body: (
          <>
            top + left pixel rulers on the canvas, zoom-aware tick spacing, live
            cursor coords.
          </>
        ),
      },
      {
        title: 'Self-host distribution v1.0',
        body: (
          <>
            one-time-purchase Odoo bundle. See the{' '}
            <a
              href="https://github.com/vewport/vewport"
              rel="noopener"
              className="link-underline font-medium text-accent-fg"
            >
              GitHub release
            </a>{' '}
            for the install script.
          </>
        ),
      },
      {
        title: 'Marketing site',
        body: (
          <>
            the page you&rsquo;re on. Locale routing for en/nl/de/fr, full
            pricing builder, features deep-dive, customers + use-cases.
          </>
        ),
      },
    ],
  },
  {
    month: 'April 2026',
    entries: [
      {
        title: 'Settings: General + Security + Organization',
        body: (
          <>
            finished the per-user + per-org settings surface (profile, password
            change, org name, timezone, language).
          </>
        ),
      },
      {
        title: 'Sign-in via Google, Microsoft, GitHub, Odoo',
        body: (
          <>
            OAuth sign-in included on every plan. No per-seat identity
            surcharge.
          </>
        ),
      },
      {
        title: 'Workflow stepper',
        body: (
          <>
            sticky guide above the dashboard that highlights where you are in the
            build flow.
          </>
        ),
      },
      {
        title: 'Team management',
        body: (
          <>
            invite by email, role changes, ownership transfer with
            typed-confirmation guard.
          </>
        ),
      },
    ],
  },
];

export function ChangelogPageBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <>
      <JsonLd
        id="changelog-jsonld"
        data={breadcrumbJsonLd(locale, [
          { label: siteConfig.name, path: '/' },
          { label: 'Vewport changelog', path: '/changelog' },
        ])}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Hero — centered headline over the aurora backdrop */}
        <section className="bg-aurora">
          <div className="mx-auto max-w-screen px-4 pb-10 pt-14 sm:px-6 sm:pt-24 lg:px-8 lg:pb-16">
            <div className="mx-auto flex max-w-2xl flex-col items-center text-center">
              <Eyebrow label="Changelog" />
              <h1 className="t-display mt-4 text-ink-1">What shipped, when.</h1>
              <p className="t-lead mt-5 max-w-xl text-ink-2">
                A short, human-readable log of customer-visible product changes.
                The full self-host CHANGELOG.md is on GitHub.
              </p>
            </div>
          </div>
        </section>

        {/* 2026 — Public beta: dated list of clean Panel entries */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
            <div className="max-w-3xl">
              <SectionHead eyebrow="2026" title="Public beta" />
              <div className="mt-10 space-y-10 sm:mt-12 sm:space-y-14">
                {RELEASES.map((release) => (
                  <div key={release.month}>
                    <h3 className="t-h3 text-ink-1">{release.month}</h3>
                    <div className="mt-4 grid gap-3 sm:mt-6 sm:gap-4 md:grid-cols-2">
                      {release.entries.map((entry) => (
                        <Panel key={entry.title} as="article">
                          <h4 className="t-card-title text-ink-1">
                            {entry.title}
                          </h4>
                          <p className="mt-2 text-sm leading-relaxed text-ink-2">
                            {entry.body}
                          </p>
                        </Panel>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-10 text-sm leading-relaxed text-ink-3 sm:mt-12">
                For the full per-commit log, see the{' '}
                <a
                  href="https://github.com/vewport/vewport/commits/main"
                  rel="noopener"
                  className="link-underline font-medium text-accent-fg"
                >
                  GitHub history
                </a>
                .
              </p>
            </div>
          </div>
        </section>

        <CtaBand locale={locale} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
