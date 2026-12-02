'use client';

import { useDraggable } from '@dnd-kit/core';
import { useTranslations } from 'next-intl';
import { FolderInput } from 'lucide-react';
import { MediaType, type MediaAsset } from '@vewport/shared-types';
import { cn } from '@/lib/utils';
import { Thumbnail } from '@/components/shared/Thumbnail';
import { mediaTypeFallbackIcon } from '@/lib/format-media';
import { assetMoveTarget, type MediaDragData } from './folder-scope';
import { smallestOptimizedVariantUrl } from './format';

interface MediaDraggableProps {
  asset: MediaAsset;
  children: React.ReactNode;
  className?: string;
}

/**
 * Grid wrapper that makes a whole media card draggable onto a folder (RFC §10).
 * The entire card body carries the drag listeners, so users grab the card
 * itself — there is no separate handle to discover (a handle read as a
 * reorder grip even though the list is sorted, not orderable).
 *
 * A plain click still previews / selects and the per-card action buttons still
 * fire: the page configures a MouseSensor with a distance threshold and a
 * TouchSensor with a press-and-hold delay, so a tap or click never starts a
 * drag — only a deliberate drag (mouse move past the threshold, or a long
 * press on touch) does. Page scrolling on touch is preserved because the
 * delay lets a swipe through before a drag can begin. The "Move to folder…"
 * dialog remains the explicit, fully keyboard/AT-accessible fallback.
 *
 * EMBED / STREAM assets are still draggable: a folder is a metadata home, not a
 * bytes location, so embeds belong in folders too.
 */
export function MediaDraggable({
  asset,
  children,
  className,
}: MediaDraggableProps): JSX.Element {
  const t = useTranslations('media.folders');
  const data: MediaDragData = {
    kind: 'media',
    assetId: asset.id,
    fileName: asset.fileName,
    currentTarget: assetMoveTarget(asset.folderId),
  };
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: `media-drag:${asset.id}`,
    data,
  });

  return (
    <div
      ref={setNodeRef}
      {...listeners}
      data-testid="media-draggable"
      // The card body is the drag activator. Keep `cursor-grab` as the
      // affordance; interactive children (action buttons, checkbox) reset
      // their own cursor and stop the drag activators from firing.
      aria-label={t('dragHandleAria', { name: asset.fileName })}
      className={cn(
        'group relative cursor-grab touch-pan-y active:cursor-grabbing',
        isDragging && 'opacity-40',
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * The floating preview shown under the cursor / finger while a card is being
 * dragged (rendered by the page's dnd-kit `<DragOverlay>`). A compact chip —
 * thumbnail + name + "drop on a folder" hint — that reads as "I'm carrying
 * this file", tilted slightly for a lifted feel.
 */
export function MediaDragOverlay({ asset }: { asset: MediaAsset }): JSX.Element {
  const t = useTranslations('media.folders');
  return (
    <div
      data-testid="media-drag-overlay"
      className="flex w-60 max-w-[80vw] rotate-2 items-center gap-3 rounded-xl border border-accent-primary/70 bg-bg-secondary/95 p-2 shadow-2xl ring-1 ring-accent-primary/30 backdrop-blur"
    >
      <div className="h-12 w-12 shrink-0 overflow-hidden rounded-md">
        <Thumbnail
          // A 48px drag ghost never needs the full-res original: for images,
          // prefer the smallest optimized variant, then the JPEG thumbnail —
          // and stop there. No `?? asset.url` escalation (unlike other
          // surfaces): a stale/missing thumbnail on a lifted card just shows
          // the type icon fallback instead of pulling a multi-MB original
          // mid-drag. Non-image types keep the thumbnail→original chain
          // since they have no optimized-variant manifest.
          src={
            asset.mediaType === MediaType.IMAGE
              ? (smallestOptimizedVariantUrl(asset.optimizedVariants) ?? asset.thumbnailUrl)
              : (asset.thumbnailUrl ?? asset.url)
          }
          alt={asset.fileName}
          fallbackIcon={mediaTypeFallbackIcon(asset.mediaType)}
          fallbackIconSize={20}
          className="h-full w-full"
          imgClassName="h-full w-full object-cover"
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-text-primary">
          {asset.fileName}
        </div>
        <div className="mt-0.5 flex items-center gap-1 text-xs text-accent-text">
          <FolderInput className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{t('dragHandle')}</span>
        </div>
      </div>
    </div>
  );
}
