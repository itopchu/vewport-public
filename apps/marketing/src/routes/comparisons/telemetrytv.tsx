import type { Metadata } from 'next';
import { ComparisonPageBody, comparisonMetadata } from './comparison-page';
import type { Locale } from '@/lib/i18n/config';

export function telemetryTvMetadata(locale: Locale): Metadata {
  return comparisonMetadata(locale, 'telemetrytv');
}

export function TelemetryTvComparisonBody({ locale }: { locale: Locale }): JSX.Element {
  return <ComparisonPageBody locale={locale} slug="telemetrytv" />;
}
