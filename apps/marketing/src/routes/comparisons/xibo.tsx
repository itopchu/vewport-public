import type { Metadata } from 'next';
import { ComparisonPageBody, comparisonMetadata } from './comparison-page';
import type { Locale } from '@/lib/i18n/config';

export function xiboMetadata(locale: Locale): Metadata {
  return comparisonMetadata(locale, 'xibo');
}

export function XiboComparisonBody({ locale }: { locale: Locale }): JSX.Element {
  return <ComparisonPageBody locale={locale} slug="xibo" />;
}
