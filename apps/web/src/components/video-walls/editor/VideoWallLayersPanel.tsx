'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import {
  ChevronDown,
  ChevronsDown,
  ChevronsUp,
  ChevronUp,
  Image as ImageIcon,
  Monitor,
  Square,
} from 'lucide-react';
import type { DirectElement, VideoWallTile, Zone } from '@vewport/shared-types';
import { cn } from '@/lib/utils';
import {
  sortedTiles,
  useVideoWallEditorStore,
  type SelectionKind,
} from '@/stores/videoWallEditorStore';

interface LayerRow {
  kind: SelectionKind;
  id: string;
  label: string;
  /** Index inside the kind's own array (used to disable end-of-stack buttons). */
  idx: number;
  /** Total length of the kind's array. */
  total: number;
}

/**
 * Left rail listing every tile, zone and element on the playground
 * in top-of-stack-first order. Click a row to select; the small button
 * cluster reorders within the row's own kind (cross-kind reordering
 * isn't expressible in the data model — tiles always render behind
 * zones which always render behind elements).
 *
 * Pairs with Alt+click on the canvas, which cycles through items
 * stacked under the cursor when overlapping makes selection ambiguous.
 */
export function VideoWallLayersPanel(): JSX.Element {
  const t = useTranslations('videoWalls.editor.layers');
  const layout = useVideoWallEditorStore((s) => s.layout);
  const tiles = useVideoWallEditorStore((s) => s.tiles);
  const selection = useVideoWallEditorStore((s) => s.selection);
  const select = useVideoWallEditorStore((s) => s.select);
  const reorderItem = useVideoWallEditorStore((s) => s.reorderItem);
  const bringToFront = useVideoWallEditorStore((s) => s.bringToFront);
  const sendToBack = useVideoWallEditorStore((s) => s.sendToBack);

  /**
   * Flattened, top-first list: elements (frontmost), then zones, then
   * tiles (backmost). Within each kind, later array entries render
   * later (= on top), so they're listed first.
   */
  const rows = useMemo<LayerRow[]>(() => {
    if (!layout) return [];
    const out: LayerRow[] = [];
    const els = layout.elements;
    for (let i = els.length - 1; i >= 0; i -= 1) {
      const el = els[i];
      if (el) out.push(elementRow(el, i, els.length));
    }
    const zns = layout.zones;
    for (let i = zns.length - 1; i >= 0; i -= 1) {
      const z = zns[i];
      if (z) out.push(zoneRow(z, i, zns.length));
    }
    const tls = sortedTiles(tiles);
    for (let i = tls.length - 1; i >= 0; i -= 1) {
      const tile = tls[i];
      if (tile) out.push(tileRow(tile, i, tls.length));
    }
    return out;
  }, [layout, tiles]);

  if (!layout) return <aside className="w-56 border-r border-border" />;

  return (
    <aside
      className="flex w-56 shrink-0 flex-col overflow-hidden border-r border-border bg-bg-secondary"
      data-testid="layout-editor-layers"
      data-tour-id="videowall-layers"
    >
      <header className="flex items-center justify-between border-b border-border px-3 py-2">
        <h2 className="font-display text-xs font-semibold uppercase tracking-wide text-text-tertiary">
          {t('title')}
        </h2>
        <span
          className="font-mono text-[0.625rem] text-text-tertiary"
          aria-label={t('countAria', { count: rows.length })}
        >
          {rows.length}
        </span>
      </header>

      {rows.length === 0 ? (
        <p className="px-3 py-4 text-xs leading-relaxed text-text-tertiary">
          {t('empty')}
        </p>
      ) : (
        <ul className="flex-1 overflow-y-auto py-1">
          {rows.map((row) => {
            const isSelected =
              selection?.kind === row.kind && selection.id === row.id;
            const canMoveUp = row.idx < row.total - 1;
            const canMoveDown = row.idx > 0;
            return (
              <li
                key={`${row.kind}-${row.id}`}
                className={cn(
                  'group flex items-center gap-1 px-2 py-1.5',
                  isSelected ? 'bg-accent-primary/15' : 'hover:bg-bg-tertiary',
                )}
              >
                <button
                  type="button"
                  onClick={() => select(row.kind, row.id)}
                  className={cn(
                    'flex min-w-0 flex-1 items-center gap-2 truncate text-left text-xs',
                    isSelected
                      ? 'text-text-primary'
                      : 'text-text-secondary hover:text-text-primary',
                  )}
                  data-testid={`layout-editor-layer-${row.kind}-${row.id}`}
                  aria-pressed={isSelected}
                >
                  <KindIcon kind={row.kind} />
                  <span className="truncate">{row.label}</span>
                </button>
                <div
                  className={cn(
                    'flex items-center gap-0.5 opacity-0 transition-opacity',
                    'group-hover:opacity-100 focus-within:opacity-100',
                    isSelected ? 'opacity-100' : undefined,
                  )}
                >
                  <ReorderButton
                    title={t('bringToFront')}
                    disabled={!canMoveUp}
                    onClick={() => bringToFront(row.kind, row.id)}
                  >
                    <ChevronsUp className="h-3 w-3" aria-hidden />
                  </ReorderButton>
                  <ReorderButton
                    title={t('moveUp')}
                    disabled={!canMoveUp}
                    onClick={() => reorderItem(row.kind, row.id, 'up')}
                  >
                    <ChevronUp className="h-3 w-3" aria-hidden />
                  </ReorderButton>
                  <ReorderButton
                    title={t('moveDown')}
                    disabled={!canMoveDown}
                    onClick={() => reorderItem(row.kind, row.id, 'down')}
                  >
                    <ChevronDown className="h-3 w-3" aria-hidden />
                  </ReorderButton>
                  <ReorderButton
                    title={t('sendToBack')}
                    disabled={!canMoveDown}
                    onClick={() => sendToBack(row.kind, row.id)}
                  >
                    <ChevronsDown className="h-3 w-3" aria-hidden />
                  </ReorderButton>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}

function elementRow(
  el: DirectElement,
  idx: number,
  total: number,
): LayerRow {
  return { kind: 'element', id: el.id, label: el.kind, idx, total };
}

function zoneRow(z: Zone, idx: number, total: number): LayerRow {
  return { kind: 'zone', id: z.id, label: z.name, idx, total };
}

function tileRow(tile: VideoWallTile, idx: number, total: number): LayerRow {
  return { kind: 'tile', id: tile.id, label: tile.name, idx, total };
}

function KindIcon({ kind }: { kind: SelectionKind }): JSX.Element {
  const className = 'h-3.5 w-3.5 shrink-0';
  // Tile — cyan to match its canvas frame.
  if (kind === 'tile')
    return <Monitor className={cn(className, 'text-cyan-400')} aria-hidden />;
  if (kind === 'zone')
    return <Square className={cn(className, 'text-[color:var(--tone-brand-fg)]')} aria-hidden />;
  return <ImageIcon className={cn(className, 'text-amber-400')} aria-hidden />;
}

function ReorderButton({
  title,
  disabled,
  onClick,
  children,
}: {
  title: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'rounded p-0.5 text-text-tertiary transition-colors',
        'hover:bg-bg-tertiary hover:text-text-primary',
        'disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent',
      )}
    >
      {children}
    </button>
  );
}
