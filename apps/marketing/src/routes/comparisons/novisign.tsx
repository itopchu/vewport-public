import type { Metadata } from 'next';
import { ComparisonPageBody, comparisonMetadata } from './comparison-page';
import type { Locale } from '@/lib/i18n/config';

export function noviSignMetadata(locale: Locale): Metadata {
  return comparisonMetadata(locale, 'novisign');
}

export function NoviSignComparisonBody({ locale }: { locale: Locale }): JSX.Element {
  return <ComparisonPageBody locale={locale} slug="novisign" />;
}
