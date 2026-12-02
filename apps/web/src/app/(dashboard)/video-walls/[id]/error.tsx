'use client';

/**
 * Error boundary for a single video-wall editor. A bad camera/crop field or a
 * detached member screen is confined here — the user can retry or jump back
 * to the video-walls list without losing the dashboard shell. (The nav i18n
 * key for video walls is historically `layouts`.)
 */
import { useTranslations } from 'next-intl';
import { SectionError } from '@/components/shared/section-error';

export default function VideoWallDetailError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}): JSX.Element {
  const nav = useTranslations('nav');
  return <SectionError {...props} backHref="/video-walls" backLabel={nav('layouts')} />;
}
