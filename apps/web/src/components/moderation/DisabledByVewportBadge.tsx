'use client';

import { ShieldOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

interface DisabledByVewportBadgeProps {
  /** The moderation reason recorded by platform staff, or null. */
  reason?: string | null;
  /** Hide the leading icon for very dense rows (Details mode). */
  hideIcon?: boolean;
  className?: string;
}

/**
 * Small "Disabled by Vewport" pill rendered on a design / media asset /
 * screen that platform moderation has taken down (`disabledAt` /
 * `moderationDisabledAt` set). Error-tone pair so it reads as a hard
 * block, distinct from the operator's own enable/disable toggle. The
 * recorded reason rides the title attribute; detail surfaces can show
 * it inline instead. Mirrors the `SampleBadge` pattern.
 */
export function DisabledByVewportBadge({
  reason = null,
  hideIcon = false,
  className,
}: DisabledByVewportBadgeProps): JSX.Element {
  const t = useTranslations('moderation.disabledBadge');
  const title =
    reason !== null && reason.trim() !== ''
      ? t('tooltip', { reason })
      : t('tooltipNoReason');
  return (
    <span
      data-testid="moderation-disabled-badge"
      title={title}
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium leading-none',
        'bg-[color:var(--tone-error-bg)] text-[color:var(--tone-error-fg)]',
        className,
      )}
    >
      {!hideIcon && <ShieldOff className="h-3 w-3" aria-hidden />}
      {t('label')}
    </span>
  );
}
