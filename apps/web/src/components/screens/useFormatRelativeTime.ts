'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { relativeTimeShape } from './relative-time';

/**
 * Hook returning a formatter that turns an ISO timestamp into a
 * localized relative-time string using the `common.relativeTime.*`
 * catalog keys. Used by the screens-list surface (ScreenCard,
 * ScreenListRow, StatusBadge) where last-seen pills need to follow
 * the active locale.
 *
 * Non-React consumers should call {@link relativeTimeShape} directly
 * and format the shape themselves; hooks cannot be invoked outside
 * a component / hook.
 */
export function useFormatRelativeTime(): (
  iso: string | null | undefined,
) => string {
  const t = useTranslations('common.relativeTime');
  return useCallback(
    (iso: string | null | undefined): string => {
      const shape = relativeTimeShape(iso);
      switch (shape.kind) {
        case 'never':
          return t('never');
        case 'unknown':
          return t('unknown');
        case 'justNow':
          return t('justNow');
        case 'minutes':
          return t('minutes', { count: shape.count });
        case 'hours':
          return t('hours', { count: shape.count });
        case 'days':
          return t('days', { count: shape.count });
      }
    },
    [t],
  );
}
