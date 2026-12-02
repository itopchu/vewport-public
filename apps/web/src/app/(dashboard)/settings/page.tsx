import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/shared/PageHeader';
import { ProfileSettingsCard } from '@/components/settings/ProfileSettingsCard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: `${t('sections.account.title')} · ${t('meta.title')}` };
}

export default async function SettingsAccountPage(): Promise<JSX.Element> {
  const t = await getTranslations('settings.sections.account');
  return (
    <div className="space-y-4">
      <PageHeader title={t('title')} description={t('description')} />
      <ProfileSettingsCard />
    </div>
  );
}
