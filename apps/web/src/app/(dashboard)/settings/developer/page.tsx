import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/shared/PageHeader';
import { ApiKeysSettingsCard } from '@/components/settings/ApiKeysSettingsCard';
import { WebhooksSettingsCard } from '@/components/settings/WebhooksSettingsCard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: `${t('sections.developer.title')} · ${t('meta.title')}` };
}

export default async function SettingsDeveloperPage(): Promise<JSX.Element> {
  const t = await getTranslations('settings.sections.developer');
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} />
      <ApiKeysSettingsCard />
      <WebhooksSettingsCard />
    </div>
  );
}
