'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { VideoWall } from '@vewport/shared-types';
import { useFormatRelativeTime } from '@/components/screens/useFormatRelativeTime';
import { VideoWallActionsMenu } from '@/components/video-walls/VideoWallActionsMenu';

interface VideoWallRowProps {
  layout: VideoWall;
  /** Called after a successful delete so the page can drop the row. */
  onDeleted: (id: string) => void;
  /** Called after a successful rename so the page can refresh the row. */
  onUpdated: (layout: VideoWall) => void;
}

/**
 * Dense Details-mode row for the Video Walls list (Windows-Explorer-style
 * alternative to the Icons grid), modeled on `DesignRow`. Columns
 * collapse to a stacked meta line below `sm` so it stays readable on a
 * phone.
 *
 * Deliberate scope decision: the row shows the SUMMARY of the wall —
 * canvas dimensions plus zone/tile counts — and does NOT resolve
 * per-zone playlist names. That would need one extra fetch per row for
 * data the detail page already presents; the list stays a cheap index.
 *
 * Rename/delete run through the shared `VideoWallActionsMenu` (same
 * component the Icons-view card uses), so the affordance — including the
 * red destructive delete — is identical in both view modes.
 */
export function VideoWallRow({
  layout,
  onDeleted,
  onUpdated,
}: VideoWallRowProps): JSX.Element {
  const t = useTranslations('videoWalls');
  const formatRelativeTime = useFormatRelativeTime();

  const zoneCount = layout.zones.length;
  const tileCount = layout.tileCount;

  return (
    <div
      data-testid="layout-row"
      data-layout-id={layout.id}
      className="group relative flex items-center gap-3 border-b border-border px-4 py-2 transition-colors last:border-b-0 hover:bg-bg-tertiary/40"
    >
      {/* Stretched link — the whole row opens the wall detail page.
          Interactive children (action menu) re-assert with relative
          z-10. */}
      <Link
        href={`/video-walls/${layout.id}`}
        className="absolute inset-0 z-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
        aria-label={t('row.openAria', { name: layout.name })}
        data-testid={'layout-row-link-' + layout.id}
      />

      <div className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-text-primary">
          {layout.name}
        </span>
        {/* Mobile-only meta — desktop columns are hidden below sm. */}
        <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-text-tertiary sm:hidden">
          <span className="font-mono">
            {layout.virtualW}×{layout.virtualH}
          </span>
          <span aria-hidden>·</span>
          <span>{t('card.zoneCount', { count: zoneCount })}</span>
          <span aria-hidden>·</span>
          <span>{t('card.tileCount', { count: tileCount })}</span>
          <span aria-hidden>·</span>
          <span>
            {t('row.updatedShort', {
              time: formatRelativeTime(layout.updatedAt),
            })}
          </span>
        </div>
      </div>

      <span className="hidden w-28 text-right font-mono text-xs text-text-tertiary sm:block">
        {layout.virtualW}×{layout.virtualH}
      </span>
      <span className="hidden w-20 text-right text-xs text-text-tertiary sm:block">
        {t('card.zoneCount', { count: zoneCount })}
      </span>
      <span className="hidden w-20 text-right text-xs text-text-tertiary sm:block">
        {t('card.tileCount', { count: tileCount })}
      </span>
      <span className="hidden w-28 text-right text-xs text-text-tertiary sm:block">
        {formatRelativeTime(layout.updatedAt)}
      </span>

      <div className="relative z-10 shrink-0">
        <VideoWallActionsMenu
          layout={layout}
          onDeleted={onDeleted}
          onUpdated={onUpdated}
        />
      </div>
    </div>
  );
}
