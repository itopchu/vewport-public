import type { Metadata } from 'next';
import { ComparisonPageBody, comparisonMetadata } from './comparison-page';
import type { Locale } from '@/lib/i18n/config';

export function screencloudMetadata(locale: Locale): Metadata {
  return comparisonMetadata(locale, 'screencloud');
}

export function ScreencloudComparisonBody({ locale }: { locale: Locale }): JSX.Element {
  return <ComparisonPageBody locale={locale} slug="screencloud" />;
}
