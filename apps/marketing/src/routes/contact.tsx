import type { Metadata } from 'next';
// v3 "clean, type-led" contact route. The shared LegalStubPage shell + SEO
// (BreadcrumbList JSON-LD via the stub, pageAlternates, i18n) are reused
// unchanged. The localized ContactForm island and the per-topic mailbox
// fallbacks are preserved verbatim — only the surrounding layout is v3.
import { LegalStubPage } from '@/components/legal/LegalStubPage';
import { ContactForm } from '@/components/contact/ContactForm';
import { siteConfig } from '@/lib/site-config';
import { pageAlternates } from '@/lib/seo/pageAlternates';
import { getMessages } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n/config';

export function contactMetadata(locale: Locale): Metadata {
  const title = 'Contact Vewport';
  const description =
    'How to reach the Vewport team — sales, support, security, and partnerships.';
  return {
    title,
    description,
    alternates: pageAlternates(locale, '/contact'),
    openGraph: {
      title,
      description,
      url: `${siteConfig.url}/${locale}/contact`,
      type: 'website',
      locale,
    },
  };
}

export function ContactPageBody({ locale }: { locale: Locale }): JSX.Element {
  const t = getMessages(locale).contact;
  // Empty base = same-origin; acceptable for the dark default until the
  // marketing container is wired with NEXT_PUBLIC_API_URL.
  const apiBase = process.env.NEXT_PUBLIC_API_URL ?? '';

  return (
    <LegalStubPage
      locale={locale}
      path="/contact"
      eyebrow={t.eyebrow}
      title={t.title}
      intro={t.intro}
    >
      {/* Primary content: the real, localized contact form. */}
      <ContactForm
        apiBase={apiBase}
        copy={{
          labelName: t.labelName,
          labelEmail: t.labelEmail,
          labelCompany: t.labelCompany,
          labelTopic: t.labelTopic,
          labelMessage: t.labelMessage,
          placeholderName: t.placeholderName,
          placeholderEmail: t.placeholderEmail,
          placeholderCompany: t.placeholderCompany,
          placeholderMessage: t.placeholderMessage,
          topicSales: t.topicSales,
          topicSupport: t.topicSupport,
          topicSecurity: t.topicSecurity,
          topicOther: t.topicOther,
          optionalTag: t.optionalTag,
          submit: t.submit,
          sending: t.sending,
          successTitle: t.successTitle,
          successBody: t.successBody,
          errorRequiredName: t.errorRequiredName,
          errorRequiredEmail: t.errorRequiredEmail,
          errorInvalidEmail: t.errorInvalidEmail,
          errorRequiredMessage: t.errorRequiredMessage,
          errorMessage: t.errorMessage,
        }}
      />

      {/* Secondary: one mailbox per topic, for visitors who prefer email. */}
      <h2>{t.emailFallbackHeading}</h2>
      <h3>{t.salesHeading}</h3>
      <p>
        {t.salesBody}
        <br />
        <a href="mailto:sales@vewport.com">sales@vewport.com</a>
      </p>
      <h3>{t.supportHeading}</h3>
      <p>
        {t.supportBody}
        <br />
        <a href="mailto:support@vewport.com">support@vewport.com</a>
      </p>
      <h3>{t.securityHeading}</h3>
      <p>
        {t.securityBody}
        <br />
        <a href="mailto:security@vewport.com">security@vewport.com</a>
      </p>
      <h3>{t.pressHeading}</h3>
      <p>
        <a href="mailto:hello@vewport.com">hello@vewport.com</a>
      </p>
    </LegalStubPage>
  );
}
