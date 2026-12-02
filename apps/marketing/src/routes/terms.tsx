import type { Metadata } from 'next';
// v3 "clean, type-led" terms route. The conversion lives entirely in the
// shared LegalStubPage (left-aligned hero + readable max-w-prose body, no
// ScrollReveal, no icons). All copy, the effective date, metadata, the
// BreadcrumbList JSON-LD, pageAlternates, and i18n are preserved verbatim.
import { LegalStubPage } from '@/components/legal/LegalStubPage';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import type { Locale } from '@/lib/i18n/config';

const EFFECTIVE_DATE = '2026-08-03';

export function termsMetadata(locale: Locale): Metadata {
  const title = 'Terms of service';
  const description =
    'The terms of service for Vewport accounts and the SaaS platform.';
  return {
    title,
    description,
    alternates: pageAlternates(locale, '/terms'),
    openGraph: {
      title,
      description,
      url: `${siteConfig.url}/${locale}/terms`,
      type: 'website',
      locale,
    },
  };
}

export function TermsPageBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <LegalStubPage
      locale={locale}
      path="/terms"
      eyebrow="Terms of service"
      title="Terms of service"
      intro="Plain-language summary of the agreement between you and Vewport. Effective date: 2026-08-03."
    >
      <p className="text-xs text-ink-3">
        <strong>Effective date:</strong> {EFFECTIVE_DATE}
      </p>

      <h2>1. Account</h2>
      <p>
        You sign up for Vewport with a real email. You are
        responsible for what you display on screens you control. You
        may not use Vewport to display content that violates
        applicable law (illegal content, hate speech, defamation,
        unlicensed copyrighted material).
      </p>

      <h2>2. Plans &amp; billing</h2>
      <p>
        Plans are billed monthly or annually as published on the{' '}
        <a href={`/${locale}/pricing`}>pricing page</a>. Annual plans
        get 17% off. Cancel any time; we don&rsquo;t pro-rate refunds
        on monthly plans, but annual cancellations get the unused
        months back to your card.
      </p>

      <h2>3. Acceptable use</h2>
      <p>
        Don&rsquo;t reverse-engineer the platform to build a competing
        product. Don&rsquo;t resell Vewport as your own SaaS
        without an explicit reseller agreement. The self-host
        distribution carries a separate{' '}
        <a href="/LICENSE-SELFHOST.md">self-host license</a>.
      </p>

      <h2>4. Data</h2>
      <p>
        You own your content and data. We process it on your behalf as
        described in the{' '}
        <a href={`/${locale}/privacy`}>privacy notice</a>. You can
        export at any time, and deleting your account purges all
        org-scoped data within 30 days (encrypted backups roll off
        within 90 days).
      </p>

      <h2>5. Service availability</h2>
      <p>
        We aim for 99.9% uptime. We don&rsquo;t commit to a binding
        SLA on Free, Starter, or Professional plans; Custom plans can
        include written uptime and support commitments. Scheduled
        maintenance is announced in advance.
      </p>

      <h2>6. Liability</h2>
      <p>
        Vewport is provided as-is during public beta. Our
        liability is capped at the amount you paid us in the 12 months
        before a claim. No consequential damages.
      </p>

      <h2>7. Subprocessor changes</h2>
      <p>
        We notify account owners by email at least 30 days before
        adding or replacing a subprocessor used to operate the
        service. The current list is published in the{' '}
        <a href={`/${locale}/privacy`}>privacy notice</a>.
      </p>

      <h2>8. Changes</h2>
      <p>
        Material changes to these terms are emailed to all account
        owners 30 days before they take effect.
      </p>

      <h2>9. Contact</h2>
      <p>
        Email{' '}
        <a href="mailto:legal@vewport.com">legal@vewport.com</a>{' '}
        for any clause questions.
      </p>
    </LegalStubPage>
  );
}
