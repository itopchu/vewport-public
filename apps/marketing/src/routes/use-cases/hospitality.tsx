import type { Metadata } from 'next';
import { VerticalPageBody, verticalMetadata } from './vertical-page';
import type { Locale } from '@/lib/i18n/config';

export function hospitalityMetadata(locale: Locale): Metadata {
  return verticalMetadata(locale, 'hospitality');
}

export function HospitalityUseCaseBody({ locale }: { locale: Locale }): JSX.Element {
  return <VerticalPageBody locale={locale} slug="hospitality" />;
}
