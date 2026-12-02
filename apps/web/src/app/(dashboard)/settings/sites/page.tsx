import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/shared/PageHeader';
import { SitesSettingsCard } from '@/components/settings/SitesSettingsCard';
import { env } from '@/lib/env';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: `${t('sections.sites.title')} · ${t('meta.title')}` };
}

export default async function SettingsSitesPage(): Promise<JSX.Element> {
  // Sites exist only to scope kiosks — while the kiosk system is dark
  // (env.kioskEnabled) this settings page 404s like any unrouted path.
  if (!env.kioskEnabled) notFound();
  const t = await getTranslations('settings.sections.sites');
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('description')} />
      <SitesSettingsCard />
    </div>
  );
}
