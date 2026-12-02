import type { Metadata } from 'next';
import { SolutionPageBody, solutionMetadata } from './solution-page';
import type { Locale } from '@/lib/i18n/config';

const SLUG = 'eu-hosted-gdpr-digital-signage';

export function euGdprMetadata(locale: Locale): Metadata {
  return solutionMetadata(locale, SLUG);
}

export function EuGdprSolutionBody({ locale }: { locale: Locale }): JSX.Element {
  return <SolutionPageBody locale={locale} slug={SLUG} />;
}
