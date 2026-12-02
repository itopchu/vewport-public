'use client';

import { Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

interface SampleBadgeProps {
  /** Hide the leading icon for very dense rows (Details mode). */
  hideIcon?: boolean;
  className?: string;
}

/**
 * Small "Sample" pill rendered on a design / playlist / screen when its
 * `isSample` flag is set — the first-run starter workspace seeded by the
 * onboarding questionnaire. Amber tone (warning token family) so it reads
 * as "temporary / example content you can clear", distinct from the
 * status badges. Rounded-full, text-xs, rem-based, no hardcoded hex.
 */
export function SampleBadge({
  hideIcon = false,
  className,
}: SampleBadgeProps): JSX.Element {
  const t = useTranslations('onboarding');
  return (
    <span
      data-testid="sample-badge"
      title={t('badge.tooltip')}
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium leading-none',
        'bg-[color:var(--tone-warning-bg)] text-[color:var(--tone-warning-fg)]',
        className,
      )}
    >
      {!hideIcon && <Sparkles className="h-3 w-3" aria-hidden />}
      {t('badge.label')}
    </span>
  );
}
