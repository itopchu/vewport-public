import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/shared/PageHeader';
import { AlertsSettingsCard } from '@/components/settings/AlertsSettingsCard';
import { EmailPreferencesCard } from '@/components/settings/EmailPreferencesCard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: `${t('sections.notifications.title')} · ${t('meta.title')}` };
}

export default async function SettingsNotificationsPage(): Promise<JSX.Element> {
  const t = await getTranslations('settings.sections.notifications');
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} />
      <AlertsSettingsCard />
      <EmailPreferencesCard />
    </div>
  );
}
