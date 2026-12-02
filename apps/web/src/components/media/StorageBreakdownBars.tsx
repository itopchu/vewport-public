'use client';

import type { StorageUsageBreakdown } from '@vewport/shared-types';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { useFormatBytes } from './format';

interface StorageBreakdownBarsProps {
  breakdown: StorageUsageBreakdown;
  /** Total used bytes — the denominator for each category's share. */
  usedBytes: number;
  className?: string;
}

/**
 * The six storage categories, in render order, paired with the dot colour
 * that marks each one. Keys map to `media.storage.breakdown.*` labels and
 * to the {@link StorageUsageBreakdown} fields one-to-one.
 */
const CATEGORIES: ReadonlyArray<{
  key: keyof StorageUsageBreakdown;
  labelKey:
    | 'media'
    | 'designs'
    | 'compositions'
    | 'playlists'
    | 'videoWalls'
    | 'recordings';
  dotClass: string;
}> = [
  { key: 'media', labelKey: 'media', dotClass: 'bg-accent-primary' },
  { key: 'designs', labelKey: 'designs', dotClass: 'bg-[color:var(--info-500)]' },
  { key: 'compositions', labelKey: 'compositions', dotClass: 'bg-status-success' },
  { key: 'playlists', labelKey: 'playlists', dotClass: 'bg-status-warning' },
  { key: 'videoWalls', labelKey: 'videoWalls', dotClass: 'bg-purple-500' },
  { key: 'recordings', labelKey: 'recordings', dotClass: 'bg-pink-500' },
];

/**
 * Dense per-category storage breakdown: one stacked share-bar plus a compact
 * legend that names each category and its byte size. Shows what is consuming
 * the org's storage (media / designs / compositions / playlists / video walls
 * / recordings). The six categories sum to `usedBytes`.
 */
export function StorageBreakdownBars({
  breakdown,
  usedBytes,
  className,
}: StorageBreakdownBarsProps): JSX.Element {
  const t = useTranslations('media.storage.breakdown');
  const fmtBytes = useFormatBytes();

  const denom = usedBytes > 0 ? usedBytes : 1;
  const rows = CATEGORIES.map((cat) => {
    const bytes = Math.max(0, breakdown[cat.key]);
    return {
      ...cat,
      bytes,
      percent: (bytes / denom) * 100,
    };
  });
  const anyData = rows.some((r) => r.bytes > 0);

  return (
    <div className={cn('w-full', className)} data-testid="storage-breakdown">
      <p className="mb-1.5 text-3xs font-medium uppercase tracking-wide text-text-tertiary">
        {t('title')}
      </p>

      {anyData ? (
        <div
          className="mb-2 flex h-1.5 w-full overflow-hidden rounded-full bg-border"
          role="img"
          aria-label={t('title')}
        >
          {rows.map((r) =>
            r.bytes > 0 ? (
              <div
                key={r.key}
                className={cn('h-full', r.dotClass)}
                style={{ width: `${r.percent}%` }}
                title={t('cellTitle', { label: t(r.labelKey), size: fmtBytes(r.bytes) })}
              />
            ) : null,
          )}
        </div>
      ) : (
        <p className="mb-2 text-xs text-text-tertiary" data-testid="storage-breakdown-empty">
          {t('empty')}
        </p>
      )}

      <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
        {rows.map((r) => (
          <li
            key={r.key}
            className="flex items-center justify-between gap-2"
            data-testid={'storage-breakdown-' + r.key}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cn('h-2 w-2 shrink-0 rounded-full', r.dotClass)} aria-hidden />
              <span className="truncate text-text-secondary">{t(r.labelKey)}</span>
            </span>
            <span className="shrink-0 font-mono text-text-primary tabular-nums">
              {fmtBytes(r.bytes)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
