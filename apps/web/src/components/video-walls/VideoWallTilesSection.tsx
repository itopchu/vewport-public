'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { KeyRound, Loader2, Monitor, Trash2 } from 'lucide-react';
import { notify } from '@/lib/notify';
import type { VideoWallTile } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Card } from '@/components/shared/card';
import { QueryError } from '@/components/shared/query-error';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { Input } from '@/components/shared/input';
import { Label } from '@/components/shared/label';
import { Switch } from '@/components/shared/switch';
import {
  useDeleteVideoWallTile,
  useUpdateVideoWallTile,
  useVideoWallTiles,
} from '@/hooks/useVideoWalls';
import { formatErrorMessage } from '@/lib/utils';
import { TilePairCodeDialog } from './TilePairCodeDialog';
import { TileStatusBadge } from './TileStatusBadge';

/**
 * The "Tiles (N)" section of the video-wall detail page — the structured
 * counterpart to the editor's canvas frames. One row per wall tile with the
 * everyday operations that don't need the canvas: rename, the live status
 * badge (patched in place by the `tile:status` socket event), the tile's
 * stable slug, the operator-shows-code pairing dialog, the enabled switch,
 * and the confirmed remove. Geometry (viewport / aspect / order) stays in
 * the editor, where it can be seen.
 */
export function VideoWallTilesSection({
  wallId,
}: {
  wallId: string;
}): JSX.Element {
  const t = useTranslations('videoWalls.detail');
  const tilesQuery = useVideoWallTiles(wallId);
  const tiles = tilesQuery.data ?? [];

  return (
    <section className="space-y-3" data-testid="layout-detail-tiles-section">
      <h2 className="flex items-center gap-2 font-display text-sm font-semibold uppercase tracking-wide text-text-tertiary">
        <Monitor className="h-4 w-4" aria-hidden />
        {t('tilesTitle', { count: tiles.length })}
      </h2>
      {tilesQuery.isLoading ? (
        <Card className="flex items-center justify-center gap-2 p-6 text-sm text-text-tertiary">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          {t('loading')}
        </Card>
      ) : tilesQuery.isError ? (
        <QueryError
          testId="layout-detail-tiles-error"
          error={tilesQuery.error}
          onRetry={() => void tilesQuery.refetch()}
        />
      ) : tiles.length === 0 ? (
        <Card
          className="p-6 text-sm text-text-tertiary"
          data-testid="layout-detail-tiles-empty"
        >
          {t('tilesEmpty')}
        </Card>
      ) : (
        <ul className="space-y-4" data-testid="layout-detail-tiles">
          {tiles.map((tile) => (
            <TileRow key={tile.id} wallId={wallId} tile={tile} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One row per wall tile. Renders live cache data (the socket patches
 * `status`/`lastSeenAt` in place); rename commits on blur, the enabled
 * switch and remove go straight to the tile PATCH/DELETE endpoints.
 */
function TileRow({
  wallId,
  tile,
}: {
  wallId: string;
  tile: VideoWallTile;
}): JSX.Element {
  const t = useTranslations('videoWalls.detail');
  const tProps = useTranslations('videoWalls.editor.tiles.props');
  const updateMut = useUpdateVideoWallTile(wallId);
  const deleteMut = useDeleteVideoWallTile(wallId);
  const { confirm, confirmElement } = useConfirm();

  const [name, setName] = useState<string>(tile.name);
  const [pairOpen, setPairOpen] = useState<boolean>(false);

  // Follow server renames (e.g. committed from the editor in another tab).
  useEffect(() => {
    setName(tile.name);
  }, [tile.name]);

  async function commitName(): Promise<void> {
    const next = name.trim();
    if (next.length === 0 || next === tile.name) {
      setName(tile.name);
      return;
    }
    try {
      await updateMut.mutateAsync({ tileId: tile.id, patch: { name: next } });
    } catch (err: unknown) {
      notify.error(t('toast.tileUpdateFailed', { error: formatErrorMessage(err) }));
      setName(tile.name);
    }
  }

  async function commitEnabled(enabled: boolean): Promise<void> {
    try {
      await updateMut.mutateAsync({ tileId: tile.id, patch: { enabled } });
    } catch (err: unknown) {
      notify.error(t('toast.tileUpdateFailed', { error: formatErrorMessage(err) }));
    }
  }

  async function handleRemove(): Promise<void> {
    if (deleteMut.isPending) return;
    const ok = await confirm({
      title: tProps('removeConfirmTitle', { name: tile.name }),
      body: tProps('removeConfirmBody'),
      confirmLabel: tProps('remove'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteMut.mutateAsync(tile.id);
      notify.success(tProps('toast.removed', { name: tile.name }));
    } catch (err: unknown) {
      notify.error(tProps('toast.removeFailed', { error: formatErrorMessage(err) }));
    }
  }

  return (
    <li
      className="rounded-lg border border-border bg-bg-secondary p-4"
      data-testid={`layout-detail-tile-${tile.id}`}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label className="text-xs font-medium text-text-secondary">
            {tProps('name')}
          </Label>
          <Input
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => void commitName()}
            disabled={updateMut.isPending}
            data-testid={`layout-detail-tile-${tile.id}-name`}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs font-medium text-text-secondary">
            {tProps('slug')}
          </Label>
          <Input
            value={tile.slug}
            readOnly
            disabled
            className="font-mono text-xs"
            data-testid={`layout-detail-tile-${tile.id}-slug`}
          />
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
        <TileStatusBadge
          status={tile.status}
          testId={`layout-detail-tile-${tile.id}-status`}
        />
        <div className="flex items-center gap-2">
          <Switch
            id={`layout-detail-tile-${tile.id}-enabled`}
            checked={tile.enabled}
            onCheckedChange={(checked) => void commitEnabled(checked)}
            disabled={updateMut.isPending}
            data-testid={`layout-detail-tile-${tile.id}-enabled`}
          />
          <Label
            htmlFor={`layout-detail-tile-${tile.id}-enabled`}
            className="text-xs font-medium text-text-secondary"
          >
            {tProps('enabled')}
          </Label>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setPairOpen(true)}
            data-testid={`layout-detail-tile-${tile.id}-pair-code`}
          >
            <KeyRound className="h-3.5 w-3.5" aria-hidden />
            {tProps('showPairCode')}
          </Button>
          <Button
            type="button"
            variant="danger"
            size="sm"
            onClick={() => void handleRemove()}
            disabled={deleteMut.isPending}
            data-testid={`layout-detail-tile-${tile.id}-remove`}
          >
            {deleteMut.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Trash2 className="h-4 w-4" aria-hidden />
            )}
            {tProps('remove')}
          </Button>
        </div>
      </div>

      <TilePairCodeDialog
        open={pairOpen}
        onOpenChange={setPairOpen}
        wallId={wallId}
        tile={tile}
      />
      {confirmElement}
    </li>
  );
}
