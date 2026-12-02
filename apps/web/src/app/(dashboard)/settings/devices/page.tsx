import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/shared/PageHeader';
import { PairingSettingsCard } from '@/components/settings/PairingSettingsCard';
import { EnrollmentTokensPanel } from '@/components/settings/EnrollmentTokensPanel';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: `${t('sections.devices.title')} · ${t('meta.title')}` };
}

export default async function SettingsDevicesPage(): Promise<JSX.Element> {
  const t = await getTranslations('settings.sections.devices');
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} />
      <PairingSettingsCard />
      <EnrollmentTokensPanel />
    </div>
  );
}
