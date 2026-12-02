import type { Metadata } from 'next';
import { ComparisonPageBody, comparisonMetadata } from './comparison-page';
import type { Locale } from '@/lib/i18n/config';

export function optisignsMetadata(locale: Locale): Metadata {
  return comparisonMetadata(locale, 'optisigns');
}

export function OptisignsComparisonBody({ locale }: { locale: Locale }): JSX.Element {
  return <ComparisonPageBody locale={locale} slug="optisigns" />;
}
