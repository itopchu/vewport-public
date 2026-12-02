import type { Metadata } from 'next';
import { VerticalPageBody, verticalMetadata } from './vertical-page';
import type { Locale } from '@/lib/i18n/config';

export function retailMetadata(locale: Locale): Metadata {
  return verticalMetadata(locale, 'retail');
}

export function RetailUseCaseBody({ locale }: { locale: Locale }): JSX.Element {
  return <VerticalPageBody locale={locale} slug="retail" />;
}
