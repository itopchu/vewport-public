import type { Metadata } from 'next';
import { VerticalPageBody, verticalMetadata } from './vertical-page';
import type { Locale } from '@/lib/i18n/config';

export function gymsMetadata(locale: Locale): Metadata {
  return verticalMetadata(locale, 'gyms');
}

export function GymsUseCaseBody({ locale }: { locale: Locale }): JSX.Element {
  return <VerticalPageBody locale={locale} slug="gyms" />;
}
