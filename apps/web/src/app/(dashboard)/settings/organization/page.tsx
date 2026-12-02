import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/shared/PageHeader';
import { OrganizationSettingsCard } from '@/components/settings/OrganizationSettingsCard';
import { BusinessProfileCard } from '@/components/settings/BusinessProfileCard';
import { DefaultContentCard } from '@/components/settings/DefaultContentCard';
import { BrandFontsCard } from '@/components/settings/BrandFontsCard';
import { WidgetPluginsCard } from '@/components/settings/WidgetPluginsCard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: `${t('sections.organization.title')} · ${t('meta.title')}` };
}

export default async function SettingsOrganizationPage(): Promise<JSX.Element> {
  const t = await getTranslations('settings.sections.organization');
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} />
      <OrganizationSettingsCard />
      <BusinessProfileCard />
      <DefaultContentCard />
      <BrandFontsCard />
      <WidgetPluginsCard />
    </div>
  );
}
