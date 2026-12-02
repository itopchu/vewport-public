import type { Metadata } from 'next';
import { ComparisonPageBody, comparisonMetadata } from './comparison-page';
import type { Locale } from '@/lib/i18n/config';

export function riseVisionMetadata(locale: Locale): Metadata {
  return comparisonMetadata(locale, 'rise-vision');
}

export function RiseVisionComparisonBody({ locale }: { locale: Locale }): JSX.Element {
  return <ComparisonPageBody locale={locale} slug="rise-vision" />;
}
