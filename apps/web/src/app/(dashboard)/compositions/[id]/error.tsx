'use client';

/**
 * Error boundary for a single composition editor. A malformed placement
 * payload or a stale design reference after a live-binding fan-out is
 * confined here — the user can retry or jump back to the compositions list
 * without losing the dashboard shell.
 */
import { useTranslations } from 'next-intl';
import { SectionError } from '@/components/shared/section-error';

export default function CompositionDetailError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}): JSX.Element {
  const nav = useTranslations('nav');
  return <SectionError {...props} backHref="/compositions" backLabel={nav('compositions')} />;
}
