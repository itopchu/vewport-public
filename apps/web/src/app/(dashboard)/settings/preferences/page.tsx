import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/shared/PageHeader';
import { AppearanceSettingsCard } from '@/components/settings/AppearanceSettingsCard';
import { TourSettingsCard } from '@/components/settings/TourSettingsCard';
import { PrivacyCookiesCard } from '@/components/settings/PrivacyCookiesCard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: `${t('sections.preferences.title')} · ${t('meta.title')}` };
}

export default async function SettingsPreferencesPage(): Promise<JSX.Element> {
  const t = await getTranslations('settings.sections.preferences');
  return (
    <div className="space-y-4">
      <PageHeader title={t('title')} description={t('description')} />
      <div className="grid gap-4 lg:grid-cols-2">
        <AppearanceSettingsCard />
        <TourSettingsCard />
      </div>
      <PrivacyCookiesCard />
    </div>
  );
}
