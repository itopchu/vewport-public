import type { Metadata } from 'next';
import { VerticalPageBody, verticalMetadata } from './vertical-page';
import type { Locale } from '@/lib/i18n/config';

export function officeMetadata(locale: Locale): Metadata {
  return verticalMetadata(locale, 'office');
}

export function OfficeUseCaseBody({ locale }: { locale: Locale }): JSX.Element {
  return <VerticalPageBody locale={locale} slug="office" />;
}
