import type { Metadata } from 'next';
// v3 "clean, type-led" redesign of /security. Shared shell + SEO/metadata
// (BreadcrumbList JSON-LD parity, no pageAlternates — matching the original)
// reused unchanged. Each topic is a left-aligned SectionHead; the encryption,
// operational, and out-of-scope practice lists become clean Panels with a
// label/value or bullet read (no decorative icons, no ScrollReveal).
import { Header } from '@/components/Header';
import { Footer } from '@/components/Footer';
import { CtaBand } from '@/components/CtaBand';
import { JsonLd } from '@/components/seo/JsonLd';
import { Eyebrow } from '@/components/v3/Eyebrow';
import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';
import { DotItem } from '@/components/v3/DotItem';
import { siteConfig } from '@/lib/site-config';
import { breadcrumbJsonLd } from '@/lib/seo/jsonld';
import type { Locale } from '@/lib/i18n/config';

export function securityMetadata(locale: Locale): Metadata {
  const title = 'Security at Vewport';
  const description =
    'How Vewport secures customer data, what we have audited, and how to report a vulnerability.';
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      url: `${siteConfig.url}/${locale}/security`,
      type: 'website',
      locale,
    },
  };
}

interface EncryptionRow {
  label: string;
  body: JSX.Element;
}

const ENCRYPTION: readonly EncryptionRow[] = [
  {
    label: 'In transit',
    body: (
      <>
        TLS 1.2+ on every public surface (vewport.com, app.vewport.com,
        api.vewport.com). Self-host: bundled nginx + Let&rsquo;s Encrypt out of
        the box.
      </>
    ),
  },
  {
    label: 'At rest',
    body: (
      <>
        postgres + S3-compatible storage encrypted with provider-managed
        keys.
      </>
    ),
  },
  {
    label: 'Passwords',
    body: (
      <>
        bcrypt with cost factor 12, no plaintext storage anywhere in the pipeline
        (logs, error reports, backups).
      </>
    ),
  },
];

const OPERATIONAL: readonly JSX.Element[] = [
  (
    <>
      Self-host backups: on-demand <code>backup</code> profile dumps Postgres to
      S3 (or any S3-compatible bucket). Configure with the host cron snippet in{' '}
      <code>distributions/odoo-selfhost/README.md</code>.
    </>
  ),
  (
    <>
      Sentry error reporting with PII scrubbing on every event (when SENTRY_DSN
      is configured).
    </>
  ),
  (
    <>
      <code>npm audit</code> on every install. SOC 2-grade dependency scanning
      (Snyk / Dependabot) is on the roadmap alongside the SOC 2 work below.
    </>
  ),
];

const OUT_OF_SCOPE: readonly string[] = [
  'Self-XSS that requires the user to paste code into devtools.',
  'Missing security headers without a corresponding exploit.',
  'Reports against staging or sandbox environments.',
  'Brute-force / DoS — we rate-limit at the edge.',
];

export function SecurityPageBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <>
      <JsonLd
        id="security-jsonld"
        data={breadcrumbJsonLd(locale, [
          { label: siteConfig.name, path: '/' },
          { label: 'Security at Vewport', path: '/security' },
        ])}
      />
      <Header locale={locale} />
      <main id="main">
        {/* Hero — centered headline over the aurora backdrop */}
        <section className="bg-aurora">
          <div className="mx-auto max-w-screen px-4 pb-10 pt-14 sm:px-6 sm:pt-24 lg:px-8 lg:pb-16">
            <div className="mx-auto flex max-w-2xl flex-col items-center text-center">
              <Eyebrow label="Security" />
              <h1 className="t-display mt-4 text-ink-1">Security at Vewport.</h1>
              <p className="t-lead mt-5 max-w-xl text-ink-2">
                What we lock down, what we audit, and how to report a
                vulnerability.
              </p>
            </div>
          </div>
        </section>

        {/* Hosting + access control — two left-aligned prose sections */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
            <div className="grid gap-10 sm:gap-12 md:grid-cols-2 lg:gap-16">
              <div className="max-w-xl">
                <SectionHead title="Hosting & data residency" />
                <p className="mt-6 text-base leading-relaxed text-ink-2 sm:mt-8">
                  EU-hosted by default — postgres + object storage live in the EU
                  region of our cloud provider. Self-hosted customers run the
                  entire stack on their own infrastructure; we have zero
                  visibility into a self-host deployment.
                </p>
              </div>
              <div className="max-w-xl">
                <SectionHead title="Access control" />
                <p className="mt-6 text-base leading-relaxed text-ink-2 sm:mt-8">
                  Four built-in roles: Owner / Admin / Editor / Viewer. OAuth
                  sign-in (Google, Microsoft, GitHub, Odoo) on every plan, plus
                  two-factor authentication and verified domains on every tier —
                  Free, Starter, Professional, and Custom — with no per-seat
                  surcharge. Read-access API keys are scoped per integration so
                  an Odoo connection can&rsquo;t escalate to admin actions.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Encryption — clean label/value Panel grid */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
            <SectionHead title="Encryption" />
            <div className="mt-8 grid gap-3 sm:gap-4 lg:mt-12 md:grid-cols-3">
              {ENCRYPTION.map((row) => (
                <Panel key={row.label} as="article">
                  <h3 className="t-card-title text-ink-1">{row.label}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-ink-2">
                    {row.body}
                  </p>
                </Panel>
              ))}
            </div>
          </div>
        </section>

        {/* Operational practices + Audits — paired clean lists */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
            <div className="grid gap-10 sm:gap-12 md:grid-cols-2 lg:gap-16">
              <div className="max-w-xl">
                <SectionHead title="Operational practices" />
                <Panel className="mt-6 sm:mt-8">
                  <ul className="space-y-3 text-sm leading-relaxed text-ink-2">
                    {OPERATIONAL.map((item, index) => (
                      <DotItem key={index}>{item}</DotItem>
                    ))}
                  </ul>
                </Panel>
              </div>
              <div className="max-w-xl">
                <SectionHead title="Audits & compliance" />
                <p className="mt-6 text-base leading-relaxed text-ink-2 sm:mt-8">
                  SOC 2 Type II is on the roadmap; not yet certified. GDPR-aligned
                  (EU team, EU hosting, DPA available on request). We will publish
                  the audit report on this page when complete.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Reporting a vulnerability + out of scope */}
        <section className="section-seam bg-bg-base">
          <div className="mx-auto max-w-screen px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
            <div className="max-w-2xl">
              <SectionHead title="Reporting a vulnerability" />
              <p className="mt-6 text-base leading-relaxed text-ink-2 sm:mt-8">
                Email{' '}
                <a
                  href="mailto:security@vewport.com"
                  className="link-underline font-medium text-accent-fg"
                >
                  security@vewport.com
                </a>{' '}
                with reproduction steps. We acknowledge within 48 hours and
                triage within 5 business days. Please don&rsquo;t open a public
                issue or post on social media before we&rsquo;ve had a chance to
                patch — coordinated disclosure protects every customer.
              </p>
            </div>
            <div className="mt-8 max-w-2xl lg:mt-12">
              <h3 className="t-card-title text-ink-1">Out of scope</h3>
              <Panel className="mt-4">
                <ul className="space-y-3 text-sm leading-relaxed text-ink-2">
                  {OUT_OF_SCOPE.map((item) => (
                    <DotItem key={item}>{item}</DotItem>
                  ))}
                </ul>
              </Panel>
              <p className="mt-6 text-xs leading-relaxed text-ink-3">
                We don&rsquo;t currently run a paid bug bounty. We do recognize
                good reporters in the changelog with their permission, and serious
                findings get a written thank-you from the team.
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
