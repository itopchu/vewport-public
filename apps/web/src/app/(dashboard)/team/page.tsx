import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TeamPageClient } from '@/components/team/TeamPageClient';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('team.page');
  return { title: t('metaTitle') };
}

export default function TeamPage(): JSX.Element {
  return <TeamPageClient />;
}
