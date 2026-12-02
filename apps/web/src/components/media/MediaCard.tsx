'use client';

import { MediaAssetStatus, MediaType, type MediaAsset } from '@vewport/shared-types';
import { Copy, Eye, Loader2, Pencil, Trash2, AlertCircle, Lock, FolderInput } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { Thumbnail } from '@/components/shared/Thumbnail';
import { DisabledByVewportBadge } from '@/components/moderation/DisabledByVewportBadge';
import { mediaTypeFallbackIcon, mediaTypeLabelKey } from '@/lib/format-media';
import { useSignedMediaUrl } from '@/hooks/useSignedMediaUrl';
import {
  formatDimensions,
  formatDuration,
  isAlphaCapableMimeType,
  smallestOptimizedVariantUrl,
  useFormatBytes,
} from './format';

interface MediaCardProps {
  asset: MediaAsset;
  selected?: boolean;
  onSelect?: (asset: MediaAsset) => void;
  onPreview?: (asset: MediaAsset) => void;
  onRename?: (asset: MediaAsset) => void;
  onDelete?: (asset: MediaAsset) => void;
  onCopyUrl?: (asset: MediaAsset) => void;
  /** Open the "Move to folder…" picker for this asset (RFC §10) — the
   *  non-drag fallback for organizing into folders. */
  onMove?: (asset: MediaAsset) => void;
  /** Click handler for tag chips. When set, chips render as buttons that
   *  filter the gallery by that tag. */
  onTagClick?: (tag: string) => void;
  /** True when this card is part of the bulk-action selection. */
  checked?: boolean;
  /** Fires on checkbox toggle; when set, a checkbox renders in the
   *  thumbnail's top-right corner. Independent from `selected` (which
   *  is the picker-style highlight used by the designer). */
  onCheckedChange?: (asset: MediaAsset, checked: boolean) => void;
}

export function MediaCard({
  asset,
  selected = false,
  onSelect,
  onPreview,
  onRename,
  onDelete,
  onCopyUrl,
  onMove,
  onTagClick,
  checked = false,
  onCheckedChange,
}: MediaCardProps): JSX.Element {
  const tActions = useTranslations('media.actions');
  const tCard = useTranslations('media.card');
  const tStatus = useTranslations('media.statusBadge');
  const tCommon = useTranslations('common');
  const fmtBytes = useFormatBytes();
  const isProcessing = asset.status === MediaAssetStatus.PROCESSING;
  const isFailed = asset.status === MediaAssetStatus.FAILED;
  // Phase 6: keep the signed URLs fresh on long-lived gallery views.
  // The hook seeds with whatever URLs the parent list response carried
  // (already signed by Phase 2) so the first paint is instant; refresh
  // fires a minute before the 1 h TTL ends.
  const signed = useSignedMediaUrl(asset.id, {
    initialUrl: asset.url,
    initialThumbnailUrl: asset.thumbnailUrl,
    initialOptimizedVariants: asset.optimizedVariants,
    enabled: !isProcessing && !isFailed,
  });

  return (
    <div
      data-testid="media-card"
      data-media-id={asset.id}
      data-media-status={asset.status}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-xl border bg-bg-secondary transition-colors',
        selected
          ? 'border-accent-primary ring-2 ring-accent-primary-muted'
          : 'border-border hover:border-[color:var(--border-2)]',
      )}
      onClick={onSelect ? () => onSelect(asset) : undefined}
      role={onSelect ? 'button' : undefined}
      tabIndex={onSelect ? 0 : undefined}
      onKeyDown={
        onSelect
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect(asset);
              }
            }
          : undefined
      }
    >
      <div className="relative aspect-video overflow-hidden bg-bg-tertiary">
        {isFailed ? (
          <div className="flex h-full w-full items-center justify-center gap-2 text-status-error">
            <AlertCircle className="h-5 w-5" aria-hidden />
            <span className="text-xs">{tStatus('processingFailed')}</span>
          </div>
        ) : isProcessing ? (
          <div className="flex h-full w-full items-center justify-center gap-2 text-text-secondary">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            <span className="text-xs">{tStatus('processing')}</span>
          </div>
        ) : signed.forbidden ? (
          <div
            className="flex h-full w-full flex-col items-center justify-center gap-1 px-2 text-center text-text-tertiary"
            data-testid="media-card-forbidden"
          >
            <Lock className="h-4 w-4" aria-hidden />
            <span className="text-xs">{tCard('unavailable')}</span>
          </div>
        ) : (
          <Thumbnail
            // Server-side thumbnails are JPEG so alpha is lost. For
            // alpha-capable source mime types (PNG/SVG/WebP/GIF) the
            // JPEG thumbnail would flatten transparency, so we prefer a
            // SMALL alpha-preserving WebP variant the optimizer already
            // authored (a few KB) instead of the multi-MB original —
            // falling back to the thumbnail, then the full original,
            // when no variant exists (legacy rows, sources < 480 px).
            //
            // Phase 6: `signed.url`/`signed.thumbnailUrl`/`signed.optimizedVariants`
            // all come from useSignedMediaUrl, which re-fetches shortly before
            // the 1 h TTL so a long-idle tab keeps a live variant tier instead
            // of falling back to a stale (expired) URL from the initial payload.
            src={
              isAlphaCapableMimeType(asset.mimeType) && asset.mediaType === MediaType.IMAGE
                ? smallestOptimizedVariantUrl(signed.optimizedVariants) ??
                  signed.thumbnailUrl ??
                  signed.url
                : signed.thumbnailUrl
            }
            alt={asset.fileName}
            fallbackIcon={mediaTypeFallbackIcon(asset.mediaType)}
            fallbackIconSize={28}
            className="h-full w-full"
            loading="lazy"
            imgTestId="media-card-thumb"
            // Show the checkerboard backdrop so users can tell a
            // flat-white background apart from a transparent one.
            alphaAware={isAlphaCapableMimeType(asset.mimeType)}
            // `object-contain` so transparent borders are not
            // cropped away by the default `object-cover`.
            imgClassName={
              isAlphaCapableMimeType(asset.mimeType)
                ? 'h-full w-full object-contain'
                : undefined
            }
          />
        )}

        <div className="absolute left-2 top-2 flex gap-1">
          <span
            className={cn(
              'rounded-full px-2 py-0.5 text-3xs font-medium uppercase tracking-wide backdrop-blur',
              asset.mediaType === MediaType.VIDEO
                ? 'bg-purple-500/30 text-purple-100'
                : 'bg-blue-500/30 text-blue-100',
            )}
          >
            {tStatus(mediaTypeLabelKey(asset.mediaType))}
          </span>
          {asset.mediaType === MediaType.VIDEO && asset.duration !== null && (
            <span className="rounded-full bg-black/50 px-2 py-0.5 text-3xs font-mono font-medium text-white backdrop-blur">
              {formatDuration(asset.duration) ?? ''}
            </span>
          )}
        </div>

        {onCheckedChange && (
          <label
            className={cn(
              'absolute right-2 top-2 flex h-6 w-6 cursor-pointer items-center justify-center rounded bg-black/50 backdrop-blur transition-opacity',
              // Touch floor (MOBILE.md §3): the 24px chip is a pointer-density
              // affordance; on touch it has to clear 44px.
              'max-lg:h-11 max-lg:w-11',
              checked
                ? 'opacity-100'
                : // Touch has no hover, so a hover-only reveal means selection
                  // can never be STARTED on a phone. Stay visible below `lg`.
                  'opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:focus-within:opacity-100',
            )}
            onClick={(e) => e.stopPropagation()}
            // Keep a press on the checkbox from arming the card's drag
            // sensors (the grid card is draggable onto a folder).
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
          >
            <input
              type="checkbox"
              data-testid="media-card-checkbox"
              checked={checked}
              onChange={(e) => onCheckedChange(asset, e.target.checked)}
              aria-label={tCard('selectAriaLabel', { name: asset.fileName })}
              className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
            />
          </label>
        )}

        {(onPreview || onRename || onDelete || onCopyUrl || onMove) && !isProcessing && (
          <div
            // A press inside the hover action bar must not arm the card's
            // drag sensors — these are clicks, not a drag-to-folder gesture.
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            // ⚠ This bar was `opacity-0` + `pointer-events-none` with only a
            // `group-hover` reveal, so on touch Preview / Copy URL / Move /
            // Rename / Delete were ALL unreachable — a functional defect, not
            // a cosmetic one (MOBILE.md §3). Below `lg` it is always on;
            // `gap-2` keeps the 8px spacing minimum between 44px boxes.
            className="pointer-events-auto absolute inset-x-0 bottom-0 flex items-center justify-end gap-1 bg-gradient-to-t from-black/80 to-transparent p-2 opacity-100 transition-opacity max-lg:gap-2 lg:pointer-events-none lg:opacity-0 lg:group-hover:pointer-events-auto lg:group-hover:opacity-100"
          >
            {onPreview && (
              <IconAction label={tActions('preview')} testId="media-card-preview" onClick={() => onPreview(asset)}>
                <Eye className="h-3.5 w-3.5" aria-hidden />
              </IconAction>
            )}
            {onCopyUrl && (
              <IconAction label={tActions('copyUrl')} testId="media-card-copy" onClick={() => onCopyUrl(asset)}>
                <Copy className="h-3.5 w-3.5" aria-hidden />
              </IconAction>
            )}
            {onMove && (
              <IconAction label={tActions('moveToFolder')} testId="media-card-move" onClick={() => onMove(asset)}>
                <FolderInput className="h-3.5 w-3.5" aria-hidden />
              </IconAction>
            )}
            {onRename && (
              <IconAction label={tActions('rename')} testId="media-card-rename" onClick={() => onRename(asset)}>
                <Pencil className="h-3.5 w-3.5" aria-hidden />
              </IconAction>
            )}
            {onDelete && (
              <IconAction label={tCommon('delete')} testId="media-delete" onClick={() => onDelete(asset)}>
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </IconAction>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-1 p-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-sm font-medium text-text-primary" title={asset.fileName}>
            {asset.fileName}
          </h3>
          {asset.disabledAt != null && (
            <DisabledByVewportBadge
              className="shrink-0"
              reason={asset.disabledReason ?? null}
            />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-text-tertiary">
          <span className="whitespace-nowrap">{fmtBytes(asset.fileSize)}</span>
          {formatDimensions(asset.width, asset.height) && (
            <>
              <span aria-hidden>·</span>
              <span className="whitespace-nowrap">{formatDimensions(asset.width, asset.height)}</span>
            </>
          )}
        </div>
        {asset.tags.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {asset.tags.slice(0, 3).map((tag) =>
              onTagClick ? (
                <button
                  key={tag}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onTagClick(tag);
                  }}
                  className="rounded-full bg-bg-tertiary px-2 py-0.5 text-3xs font-medium text-text-secondary transition-colors hover:bg-accent-primary-muted hover:text-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
                  aria-label={tCard('filterByTagAria', { tag })}
                >
                  {tag}
                </button>
              ) : (
                <span
                  key={tag}
                  className="rounded-full bg-bg-tertiary px-2 py-0.5 text-3xs font-medium text-text-secondary"
                >
                  {tag}
                </span>
              ),
            )}
            {asset.tags.length > 3 && (
              <span className="text-3xs text-text-tertiary">
                {tCard('moreTags', { count: asset.tags.length - 3 })}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface IconActionProps {
  label: string;
  testId?: string;
  onClick: () => void;
  children: React.ReactNode;
}

function IconAction({ label, testId, onClick, children }: IconActionProps): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-testid={testId}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-bg-secondary/80 text-text-primary backdrop-blur transition-colors hover:bg-bg-secondary max-lg:h-11 max-lg:w-11"
    >
      {children}
    </button>
  );
}
