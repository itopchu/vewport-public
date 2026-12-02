import type { Metadata } from 'next';
import { ComparisonPageBody, comparisonMetadata } from './comparison-page';
import type { Locale } from '@/lib/i18n/config';

export function raydiantMetadata(locale: Locale): Metadata {
  return comparisonMetadata(locale, 'raydiant');
}

export function RaydiantComparisonBody({ locale }: { locale: Locale }): JSX.Element {
  return <ComparisonPageBody locale={locale} slug="raydiant" />;
}
