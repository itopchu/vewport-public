import type { Metadata } from 'next';
import { VerticalPageBody, verticalMetadata } from './vertical-page';
import type { Locale } from '@/lib/i18n/config';

export function restaurantsMetadata(locale: Locale): Metadata {
  return verticalMetadata(locale, 'restaurants');
}

export function RestaurantsUseCaseBody({ locale }: { locale: Locale }): JSX.Element {
  return <VerticalPageBody locale={locale} slug="restaurants" />;
}
