import type { Metadata } from 'next';
// v3 "clean, type-led" cookie-policy route. The conversion lives entirely in
// the shared LegalStubPage (left-aligned hero + readable max-w-prose body, no
// ScrollReveal, no icons). All copy, the cookie/storage inventory tables, the
// effective date, metadata, the BreadcrumbList JSON-LD, pageAlternates, and
// i18n are preserved verbatim.
import { LegalStubPage } from '@/components/legal/LegalStubPage';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import type { Locale } from '@/lib/i18n/config';

const EFFECTIVE_DATE = '2026-06-12';

export function cookiePolicyMetadata(locale: Locale): Metadata {
  const title = 'Cookie policy';
  const description =
    'Every cookie and local-storage entry Vewport sets, what each one does, how long it lives, and how to change your choice.';
  return {
    title,
    description,
    alternates: pageAlternates(locale, '/cookie-policy'),
    openGraph: {
      title,
      description,
      url: `${siteConfig.url}/${locale}/cookie-policy`,
      type: 'website',
      locale,
    },
  };
}

/**
 * The complete first-party cookie / storage inventory. Every row here is
 * verified against the code that sets it — if you add a cookie, add a row
 * (the no-fabrication rule applies in both directions: nothing invented,
 * nothing omitted).
 */
const FIRST_PARTY_COOKIES: ReadonlyArray<{
  name: string;
  purpose: string;
  category: string;
  duration: string;
}> = [
  {
    name: 'vewport.consent',
    purpose:
      'Remembers the consent choice you made in the cookie banner so we never ask twice.',
    category: 'Essential',
    duration: '180 days',
  },
  {
    name: 'NEXT_LOCALE',
    purpose: 'Remembers the language you picked for this site.',
    category: 'Preference',
    duration: '1 year',
  },
  {
    name: 'vewport.attribution',
    purpose:
      'A first-party note of how you found us (e.g. a campaign tag or referrer) so a later sign-up can be attributed. Never shared with third parties.',
    category: 'Functional',
    duration: '30 days',
  },
];

const CONSENT_GATED: ReadonlyArray<{
  name: string;
  provider: string;
  purpose: string;
  category: string;
}> = [
  {
    name: 'ph_* (several keys)',
    provider: 'PostHog (EU-hosted)',
    purpose:
      'Product analytics — which pages help people get started. Loads only after you accept "Product analytics".',
    category: 'Analytics',
  },
  {
    name: '_ga, _ga_*',
    provider: 'Google Analytics 4',
    purpose:
      'Aggregate traffic measurement, governed by Google Consent Mode v2 (default: denied). Loads only after you accept "Marketing".',
    category: 'Marketing',
  },
];

export function CookiePolicyPageBody({ locale }: { locale: Locale }): JSX.Element {
  return (
    <LegalStubPage
      locale={locale}
      path="/cookie-policy"
      eyebrow="Cookie policy"
      title="Cookies, plainly"
      intro={`Every cookie this site can set, what it does, and how to change your mind. Effective date: ${EFFECTIVE_DATE}.`}
    >
      <p className="text-xs text-ink-3">
        <strong>Effective date:</strong> {EFFECTIVE_DATE}
      </p>

      <h2>The short version</h2>
      <p>
        The marketing site sets three small first-party cookies that make the
        site work. Analytics cookies exist, but <strong>nothing loads until
        you say yes</strong> in the banner — declining is one click and is
        remembered just as long as accepting.
      </p>

      <h2>Cookies we set ourselves</h2>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>What it does</th>
            <th>Category</th>
            <th>Lifetime</th>
          </tr>
        </thead>
        <tbody>
          {FIRST_PARTY_COOKIES.map((c) => (
            <tr key={c.name}>
              <td>
                <code>{c.name}</code>
              </td>
              <td>{c.purpose}</td>
              <td>{c.category}</td>
              <td>{c.duration}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Cookies that need your consent first</h2>
      <p>
        These only exist after you accept the matching category in the
        banner. If the analytics service isn&rsquo;t configured for this
        deployment, the tracker never loads at all — consent or not.
      </p>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Provider</th>
            <th>What it does</th>
            <th>Category</th>
          </tr>
        </thead>
        <tbody>
          {CONSENT_GATED.map((c) => (
            <tr key={c.name}>
              <td>
                <code>{c.name}</code>
              </td>
              <td>{c.provider}</td>
              <td>{c.purpose}</td>
              <td>{c.category}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Local storage (not cookies)</h2>
      <ul>
        <li>
          <strong>This site:</strong> <code>vewport.marketing.theme</code> —
          your light/dark choice. Stays in your browser; never sent to us.
        </li>
        <li>
          <strong>The dashboard</strong> ({siteConfig.appUrl}):{' '}
          <code>vewport.auth</code> holds your session after you sign in
          (essential — the product cannot work without it) and{' '}
          <code>vewport.ui</code> remembers interface preferences such as view
          modes. Both live only in your browser&rsquo;s local storage.
        </li>
        <li>
          <strong>The screen player:</strong> a paired screen stores its
          pairing credential locally so it can reconnect after a reboot.
          It contains no personal data and never tracks viewers.
        </li>
      </ul>

      <h2>Changing your mind</h2>
      <p>
        Use the <strong>Cookie settings</strong> button in the footer of any
        page to reopen the banner and change your choice — withdrawing
        consent is the same one click as giving it. Deleting the{' '}
        <code>vewport.consent</code> cookie in your browser also brings the
        banner back.
      </p>

      <h2>Questions</h2>
      <p>
        Email <a href="mailto:legal@vewport.com">legal@vewport.com</a>.
        The broader picture — what data we hold and why — lives in the{' '}
        <a href={`/${locale}/privacy`}>privacy notice</a>.
      </p>
    </LegalStubPage>
  );
}
