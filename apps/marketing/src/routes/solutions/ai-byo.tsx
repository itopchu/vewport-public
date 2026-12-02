import type { Metadata } from 'next';
import { SolutionPageBody, solutionMetadata } from './solution-page';
import type { Locale } from '@/lib/i18n/config';

const SLUG = 'ai-digital-signage-bring-your-own-ai';

export function aiByoMetadata(locale: Locale): Metadata {
  return solutionMetadata(locale, SLUG);
}

export function AiByoSolutionBody({ locale }: { locale: Locale }): JSX.Element {
  return <SolutionPageBody locale={locale} slug={SLUG} />;
}
