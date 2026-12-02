import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/shared/PageHeader';
import { ClearWorkspaceCard } from '@/components/settings/ClearWorkspaceCard';
import { DeleteAccountCard } from '@/components/settings/DeleteAccountCard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: `${t('sections.danger.title')} · ${t('meta.title')}` };
}

export default async function SettingsDangerPage(): Promise<JSX.Element> {
  const t = await getTranslations('settings.sections.danger');
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} />
      <ClearWorkspaceCard />
      <DeleteAccountCard />
    </div>
  );
}
