'use client';

import type { MediaAsset } from '@vewport/shared-types';
import { MediaCard } from './MediaCard';
import { MediaDraggable } from './MediaDraggable';

interface MediaGridProps {
  assets: MediaAsset[];
  selectedId?: string;
  onSelect?: (asset: MediaAsset) => void;
  onPreview?: (asset: MediaAsset) => void;
  onRename?: (asset: MediaAsset) => void;
  onDelete?: (asset: MediaAsset) => void;
  onCopyUrl?: (asset: MediaAsset) => void;
  onMove?: (asset: MediaAsset) => void;
  onTagClick?: (tag: string) => void;
  checkedIds?: ReadonlySet<string>;
  onCheckedChange?: (asset: MediaAsset, checked: boolean) => void;
  /** When true, the whole card is draggable onto a folder (RFC §10). */
  draggable?: boolean;
}

export function MediaGrid({
  assets,
  selectedId,
  onSelect,
  onPreview,
  onRename,
  onDelete,
  onCopyUrl,
  onMove,
  onTagClick,
  checkedIds,
  onCheckedChange,
  draggable = false,
}: MediaGridProps): JSX.Element {
  return (
    <div
      data-testid="media-grid"
      className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5"
    >
      {assets.map((asset) => {
        const card = (
          <MediaCard
            asset={asset}
            selected={asset.id === selectedId}
            onSelect={onSelect}
            onPreview={onPreview}
            onRename={onRename}
            onDelete={onDelete}
            onCopyUrl={onCopyUrl}
            onMove={onMove}
            onTagClick={onTagClick}
            checked={checkedIds?.has(asset.id) ?? false}
            onCheckedChange={onCheckedChange}
          />
        );
        return draggable ? (
          <MediaDraggable key={asset.id} asset={asset} className="group">
            {card}
          </MediaDraggable>
        ) : (
          <div key={asset.id} className="group">
            {card}
          </div>
        );
      })}
    </div>
  );
}
