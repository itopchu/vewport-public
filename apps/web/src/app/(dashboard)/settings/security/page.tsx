import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/shared/PageHeader';
import { SecuritySettingsCard } from '@/components/settings/SecuritySettingsCard';
import { TwoFactorSettingsCard } from '@/components/settings/TwoFactorSettingsCard';
import { SamlSettingsCard } from '@/components/settings/SamlSettingsCard';
import { VerifiedDomainsCard } from '@/components/settings/VerifiedDomainsCard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: `${t('sections.security.title')} · ${t('meta.title')}` };
}

export default async function SettingsSecurityPage(): Promise<JSX.Element> {
  const t = await getTranslations('settings.sections.security');
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} />
      <SecuritySettingsCard />
      <TwoFactorSettingsCard />
      <SamlSettingsCard />
      {/* Directly below SAML: a verified domain is what authorizes SSO to
          vouch for a person, so the dependency reads top-to-bottom. */}
      <VerifiedDomainsCard />
    </div>
  );
}
