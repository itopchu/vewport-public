'use client';

import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { iconSizeClass } from '@/lib/icon-size';

interface LoadingSpinnerProps {
  /** Pixel size — translated to a rem-based className so the spinner scales
   *  with the user's root font-size at zoom / a11y settings. */
  size?: number;
  /**
   * Visible text shown beside the spinner. When omitted, no text is
   * rendered — but an accessible name is still announced (see below).
   */
  label?: string;
  /**
   * Accessible (sr-only) name when there is no visible `label`. Defaults to
   * a localized "Loading…" (`common.loading`) so screen-reader users always
   * hear a meaningful status. Pass a more specific string (e.g. "Loading
   * invoices…") only where the extra context clearly helps.
   */
  srLabel?: string;
  className?: string;
}

export function LoadingSpinner({
  size = 20,
  label,
  srLabel,
  className,
}: LoadingSpinnerProps): JSX.Element {
  const t = useTranslations('common');
  // Prefer the visible label as the accessible name; otherwise the
  // caller-supplied srLabel; otherwise the localized default.
  const accessibleName = label ?? srLabel ?? t('loading');

  return (
    <div className={cn('flex items-center gap-3 text-text-secondary', className)} role="status">
      <Loader2 className={cn('animate-spin text-accent-primary', iconSizeClass(size))} />
      {label ? (
        <span className="text-sm">{label}</span>
      ) : (
        <span className="sr-only">{accessibleName}</span>
      )}
    </div>
  );
}
