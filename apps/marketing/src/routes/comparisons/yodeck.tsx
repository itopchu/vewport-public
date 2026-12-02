import type { Metadata } from 'next';
import { ComparisonPageBody, comparisonMetadata } from './comparison-page';
import type { Locale } from '@/lib/i18n/config';

export function yodeckMetadata(locale: Locale): Metadata {
  return comparisonMetadata(locale, 'yodeck');
}

export function YodeckComparisonBody({ locale }: { locale: Locale }): JSX.Element {
  return <ComparisonPageBody locale={locale} slug="yodeck" />;
}
