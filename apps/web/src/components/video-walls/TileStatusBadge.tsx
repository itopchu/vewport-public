'use client';

import { useTranslations } from 'next-intl';
import type { VideoWallTileStatus } from '@vewport/shared-types';

/**
 * Status → chip classes (CLAUDE.md badge recipe: tint bg + 400 text).
 * `pairing` = created but no device bound yet; `online`/`offline` follow
 * the tile's heartbeat, updated live via the `tile:status` socket event.
 */
const TILE_STATUS_BADGE: Record<VideoWallTileStatus, string> = {
  pairing: 'bg-status-warning/10 text-status-warning',
  online: 'bg-status-success/10 text-status-success',
  offline: 'bg-status-error/10 text-status-error',
};

/**
 * The lifecycle chip for one wall tile — shared by the wall editor's tile
 * inspector and the wall detail page's tile rows so the status vocabulary
 * (labels + tones) can never drift between the two surfaces.
 */
export function TileStatusBadge({
  status,
  testId,
}: {
  status: VideoWallTileStatus;
  testId?: string;
}): JSX.Element {
  const t = useTranslations('videoWalls.editor.tiles.statuses');
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${TILE_STATUS_BADGE[status]}`}
      data-testid={testId}
    >
      {t(status)}
    </span>
  );
}
