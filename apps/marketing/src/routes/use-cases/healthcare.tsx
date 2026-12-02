import type { Metadata } from 'next';
import { VerticalPageBody, verticalMetadata } from './vertical-page';
import type { Locale } from '@/lib/i18n/config';

export function healthcareMetadata(locale: Locale): Metadata {
  return verticalMetadata(locale, 'healthcare');
}

export function HealthcareUseCaseBody({ locale }: { locale: Locale }): JSX.Element {
  return <VerticalPageBody locale={locale} slug="healthcare" />;
}
