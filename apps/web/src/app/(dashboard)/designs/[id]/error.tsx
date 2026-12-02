'use client';

/**
 * Error boundary for the design editor (the Fabric/GSAP designer). An engine
 * init failure or a corrupt canvasData payload is confined here so the user
 * can retry or return to the designs list instead of crashing the whole shell.
 */
import { useTranslations } from 'next-intl';
import { SectionError } from '@/components/shared/section-error';

export default function DesignDetailError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}): JSX.Element {
  const nav = useTranslations('nav');
  return <SectionError {...props} backHref="/designs" backLabel={nav('designs')} />;
}
