import type { Metadata } from 'next';
import { ComparisonPageBody, comparisonMetadata } from './comparison-page';
import type { Locale } from '@/lib/i18n/config';

export function pickcelMetadata(locale: Locale): Metadata {
  return comparisonMetadata(locale, 'pickcel');
}

export function PickcelComparisonBody({ locale }: { locale: Locale }): JSX.Element {
  return <ComparisonPageBody locale={locale} slug="pickcel" />;
}
