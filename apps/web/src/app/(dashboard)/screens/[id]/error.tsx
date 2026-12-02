'use client';

/**
 * Error boundary for the screen detail page. A null now-playing field or a
 * malformed content payload after a fan-out is confined here so the user can
 * retry or return to the screens list without losing the dashboard shell.
 */
import { useTranslations } from 'next-intl';
import { SectionError } from '@/components/shared/section-error';

export default function ScreenDetailError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}): JSX.Element {
  const nav = useTranslations('nav');
  return <SectionError {...props} backHref="/screens" backLabel={nav('screens')} />;
}
