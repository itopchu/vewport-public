import type { Metadata } from 'next';
// v3 "clean, type-led" privacy route. The conversion lives entirely in the
// shared LegalStubPage (left-aligned hero + readable max-w-prose body, no
// ScrollReveal, no icons). All copy, the effective date, metadata, the
// BreadcrumbList JSON-LD, pageAlternates, and i18n are preserved verbatim.
import { LegalStubPage } from '@/components/legal/LegalStubPage';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import type { Locale } from '@/lib/i18n/config';

const EFFECTIVE_DATE = '2026-08-03';

export function privacyMetadata(locale: Locale): Metadata {
  const title = 'Privacy at Vewport';
  const description =
    'How Vewport handles personal data, where it is stored, and what we share with third parties.';
  return {
    title,
    description,
    alternates: pageAlternates(locale, '/privacy'),
    openGraph: {
      title,
      description,
      url: `${siteConfig.url}/${locale}/privacy`,
      type: 'website',
      locale,
    },
  };
}

export function PrivacyPageBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <LegalStubPage
      locale={locale}
      path="/privacy"
      eyebrow="Privacy notice"
      title="Privacy notice"
      intro="How Vewport handles your data, in plain language. Effective date: 2026-08-03."
    >
      <p className="text-xs text-ink-3">
        <strong>Effective date:</strong> {EFFECTIVE_DATE}
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>Account data:</strong> email, name, hashed password,
          organization name, role.
        </li>
        <li>
          <strong>Sign-in with Google, only if you use it:</strong> your
          Google account&rsquo;s email address, display name, and a
          stable account identifier — never your Google password.
        </li>
        <li>
          <strong>Usage data:</strong> what you uploaded, what played
          when, what each screen reported as online or offline.
        </li>
        <li>
          <strong>Technical data:</strong> IP address (for rate-limiting
          and abuse detection), user-agent, last-login timestamp.
        </li>
        <li>
          <strong>Analytics, only if you say yes:</strong> the marketing
          site can load privacy-focused product analytics (PostHog, EU)
          and Google Analytics — but only after you accept them in the
          cookie banner. Decline and neither ever loads.
        </li>
        <li>
          <strong>We do NOT collect:</strong> advertising cookies,
          cross-site tracking, or behavioral profiles for ad targeting —
          with or without consent.
        </li>
      </ul>

      <h2>Where it&rsquo;s stored</h2>
      <p>
        Vewport hosts production data in the EU/EEA region of our
        cloud provider. Self-hosted customers store all of the above
        on their own infrastructure — we have no visibility into a
        self-host deployment.
      </p>

      <h2>How long we keep it</h2>
      <p>
        We retain account data for as long as your subscription is
        active, plus 30 days after cancellation so you can reactivate
        without losing your library. After 30 days the account and all
        org-scoped data are permanently deleted from primary storage;
        encrypted backups roll off within 90 days of cancellation.
      </p>

      <h2>What we share — processors</h2>
      <p>
        Vewport uses the following processors to operate the
        service. Each processes only the data needed for its function:
      </p>
      <ul>
        <li>
          <strong>Stripe</strong> — billing and payment processing
          (billing email, card token, invoice metadata).
        </li>
        <li>
          <strong>Cloudflare</strong> — CDN and DNS at the edge (IP
          address, request metadata, no payload inspection). Application,
          database, and object storage run on EU-located infrastructure.
        </li>
        <li>
          <strong>Zoho (EU)</strong> — transactional email delivery
          (recipient address and the message itself) and, if you contact
          sales, your enquiry in our CRM.
        </li>
        <li>
          <strong>PostHog (EU)</strong> — consent-gated product analytics
          on the marketing site and dashboard. Loads only after you opt
          in; session recording is disabled.
        </li>
        <li>
          <strong>Google Analytics</strong> — consent-gated traffic
          measurement on the marketing site, governed by Consent Mode v2
          (default: denied).
        </li>
        <li>
          <strong>Sentry</strong> — error monitoring (stack traces and
          request context, scrubbed of personal identifiers).
        </li>
      </ul>
      <p>
        We notify account owners by email at least <strong>30 days
        before</strong> adding or replacing a subprocessor, so you can
        object before the change takes effect. No data is sold, ever.
      </p>

      <h2>Your rights</h2>
      <p>
        Access, export, correction, and deletion — email{' '}
        <a href="mailto:legal@vewport.com">legal@vewport.com</a>.
        We respond within 30 days as required by GDPR. You can also
        delete your organization yourself from Settings; that purges
        all org-scoped data.
      </p>

      <h2>Cookies</h2>
      <p>
        The marketing site sets three first-party cookies (your consent
        choice, your language, and a first-party signup-attribution note);
        analytics cookies load only after you opt in via the banner. The
        dashboard ({siteConfig.appUrl}) keeps your session in browser
        local storage. The complete inventory — every name, purpose, and
        lifetime — lives in the{' '}
        <a href={`/${locale}/cookie-policy`}>cookie policy</a>, and the
        footer&rsquo;s <strong>Cookie settings</strong> button changes
        your choice at any time.
      </p>

      <h2>Changes</h2>
      <p>
        Material changes to this notice are emailed to all account
        owners 30 days before they take effect.
      </p>
    </LegalStubPage>
  );
}
