'use client';

import type { StorageUsage, StorageUsageBreakdown } from '@vewport/shared-types';
import { useLocale, useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { exactStoragePercent, isFiniteByteLimit, useFormatBytes } from './format';
import { StorageBreakdownBars } from './StorageBreakdownBars';

interface StorageUsageRingProps {
  usage: StorageUsage | null;
  size?: number;
  showLabel?: boolean;
  /**
   * When `true` and `usage.breakdown` is present, render the dense
   * per-category breakdown (media / designs / compositions / playlists /
   * video walls / recordings) beneath the ring. Off by default so the
   * compact dashboard / header tiles stay small.
   */
  showBreakdown?: boolean;
  className?: string;
}

export function StorageUsageRing({
  usage,
  size = 56,
  showLabel = true,
  showBreakdown = false,
  className,
}: StorageUsageRingProps): JSX.Element {
  const tStorage = useTranslations('media.storage');
  const locale = useLocale();
  const fmtBytes = useFormatBytes();
  const percent = usage ? Math.min(100, Math.max(0, usage.percentUsed)) : 0;
  const pct = Math.round(percent);
  const stroke = 6;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - percent / 100);

  const color = percent >= 90 ? 'text-status-error' : percent >= 75 ? 'text-status-warning' : 'text-accent-primary';
  const usedLabel = usage ? fmtBytes(usage.usedBytes) : tStorage('empty');
  const limitLabel = usage ? fmtBytes(usage.limitBytes) : tStorage('empty');
  const warningKey =
    percent >= 90 ? 'warningCritical' : percent >= 75 ? 'warningHigh' : null;

  // The big number in the ring stays rounded; the exact figure (e.g.
  // 23.45%) is surfaced as a tooltip + caption. `null` for the
  // unlimited/unknown-cap case, where a percentage is meaningless.
  const exact =
    usage && isFiniteByteLimit(usage.limitBytes)
      ? exactStoragePercent(usage.usedBytes, usage.limitBytes)
      : null;
  const exactLabel =
    exact !== null
      ? tStorage('exactPercent', {
          pct: new Intl.NumberFormat(locale, {
            minimumFractionDigits: 0,
            maximumFractionDigits: 2,
          }).format(exact),
        })
      : null;

  const breakdown: StorageUsageBreakdown | null =
    showBreakdown && usage?.breakdown ? usage.breakdown : null;

  const ringRow = (
    <div className="flex items-center gap-3">
      <div
        className="relative flex-shrink-0"
        style={{ width: size, height: size }}
        role="img"
        aria-label={tStorage('ringAriaLabel', { pct, limit: limitLabel })}
        title={exactLabel ?? undefined}
      >
        <svg width={size} height={size} className="-rotate-90" aria-hidden>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            strokeWidth={stroke}
            className="stroke-border"
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className={cn('transition-all duration-300', color)}
            stroke="currentColor"
          />
        </svg>
        <span
          className={cn(
            'absolute inset-0 flex items-center justify-center font-mono text-xs font-semibold',
            color,
          )}
          aria-hidden
        >
          {tStorage('percentLabel', { pct })}
        </span>
        {warningKey && <span className="sr-only">{tStorage(warningKey)}</span>}
      </div>
      {showLabel && (
        <div className="whitespace-nowrap text-xs text-text-secondary">
          <div className="font-medium text-text-primary" data-testid="media-usage-used">
            {usedLabel}
          </div>
          <div data-testid="media-usage-limit">
            {tStorage('usedOfLimit', { used: usedLabel, limit: limitLabel })}
          </div>
          {exactLabel && (
            <div className="text-text-tertiary" data-testid="media-usage-exact">
              {exactLabel}
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (!breakdown) {
    return (
      <div className={cn('flex items-center gap-3', className)} data-testid="media-usage">
        {ringRow}
      </div>
    );
  }

  return (
    <div className={cn('flex flex-col gap-3', className)} data-testid="media-usage">
      {ringRow}
      <StorageBreakdownBars
        breakdown={breakdown}
        usedBytes={usage?.usedBytes ?? 0}
      />
    </div>
  );
}
