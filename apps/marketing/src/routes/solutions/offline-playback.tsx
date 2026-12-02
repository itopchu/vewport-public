import type { Metadata } from 'next';
import { SolutionPageBody, solutionMetadata } from './solution-page';
import type { Locale } from '@/lib/i18n/config';

const SLUG = 'digital-signage-offline-playback';

export function offlinePlaybackMetadata(locale: Locale): Metadata {
  return solutionMetadata(locale, SLUG);
}

export function OfflinePlaybackSolutionBody({ locale }: { locale: Locale }): JSX.Element {
  return <SolutionPageBody locale={locale} slug={SLUG} />;
}
