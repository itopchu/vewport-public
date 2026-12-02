import type { Metadata } from 'next';
import { VerticalPageBody, verticalMetadata } from './vertical-page';
import type { Locale } from '@/lib/i18n/config';

export function educationMetadata(locale: Locale): Metadata {
  return verticalMetadata(locale, 'education');
}

export function EducationUseCaseBody({ locale }: { locale: Locale }): JSX.Element {
  return <VerticalPageBody locale={locale} slug="education" />;
}
