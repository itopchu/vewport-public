'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Grid3x3 } from 'lucide-react';
import { notify } from '@/lib/notify';
import { Button } from '@/components/shared/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Input } from '@/components/shared/input';
import { Label } from '@/components/shared/label';
import { useVideoWallEditorStore } from '@/stores/videoWallEditorStore';

interface GridSetupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Upper bound on rows / columns — a 6×6 wall is already 36 panels. */
const MAX_DIMENSION = 6;

function clampDimension(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(MAX_DIMENSION, Math.round(value)));
}

/**
 * "Grid (rows × columns)" setup affordance promised by the user guide. Re-tiles
 * the wall's existing TILES (in their stable positionIndex order) onto an even
 * grid that fills the virtual canvas with no gaps — a one-click symmetric wall
 * instead of hand-positioning every slice. Cells beyond the tile count stay
 * empty for tiles added next; tiles beyond the cell count keep their viewport.
 * Pure placement math lives in the shared `gridViewports` helper, so the
 * result matches the server's auto-tiling on tile create. Every re-tiled tile
 * is marked dirty and persists on the next save.
 */
export function GridSetupDialog({
  open,
  onOpenChange,
}: GridSetupDialogProps): JSX.Element {
  const t = useTranslations('videoWalls.editor.grid');
  const tCommon = useTranslations('common');

  const layout = useVideoWallEditorStore((s) => s.layout);
  const tiles = useVideoWallEditorStore((s) => s.tiles);
  const applyGrid = useVideoWallEditorStore((s) => s.applyGrid);

  const [rows, setRows] = useState<number>(2);
  const [cols, setCols] = useState<number>(2);

  // Reset to a sensible 2×2 default each time the dialog opens.
  useEffect(() => {
    if (open) {
      setRows(2);
      setCols(2);
    }
  }, [open]);

  const tileCount = Object.keys(tiles).length;
  const cellCount = rows * cols;

  function handleApply(): void {
    if (!layout) return;
    applyGrid(rows, cols);
    notify.success(t('applied', { rows, cols }));
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-md"
        data-testid="layout-editor-grid-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label className="text-xs font-medium text-text-secondary">
              {t('rowsLabel')}
            </Label>
            <Input
              type="number"
              min={1}
              max={MAX_DIMENSION}
              value={rows}
              onChange={(e) =>
                setRows(clampDimension(Number.parseInt(e.target.value, 10)))
              }
              data-testid="layout-editor-grid-rows"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs font-medium text-text-secondary">
              {t('colsLabel')}
            </Label>
            <Input
              type="number"
              min={1}
              max={MAX_DIMENSION}
              value={cols}
              onChange={(e) =>
                setCols(clampDimension(Number.parseInt(e.target.value, 10)))
              }
              data-testid="layout-editor-grid-cols"
            />
          </div>
        </div>

        <p className="text-xs text-text-tertiary" data-testid="layout-editor-grid-summary">
          {t('summary', { cells: cellCount, tiles: tileCount })}
        </p>

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
          >
            {tCommon('cancel')}
          </Button>
          <Button
            type="button"
            onClick={handleApply}
            disabled={!layout}
            data-testid="layout-editor-grid-apply"
          >
            <Grid3x3 className="h-4 w-4" aria-hidden />
            {t('apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
