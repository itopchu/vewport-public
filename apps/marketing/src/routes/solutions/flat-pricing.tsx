import type { Metadata } from 'next';
import { SolutionPageBody, solutionMetadata } from './solution-page';
import type { Locale } from '@/lib/i18n/config';

const SLUG = 'flat-pricing-digital-signage';

export function flatPricingMetadata(locale: Locale): Metadata {
  return solutionMetadata(locale, SLUG);
}

export function FlatPricingSolutionBody({ locale }: { locale: Locale }): JSX.Element {
  return <SolutionPageBody locale={locale} slug={SLUG} />;
}
