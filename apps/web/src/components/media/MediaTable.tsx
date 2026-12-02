'use client';

import { MediaAssetStatus, MediaType, type MediaAsset, type MediaSortField } from '@vewport/shared-types';
import { Image as ImageIcon, Loader2, AlertCircle, Lock, Eye, Copy, Pencil, Trash2, FolderInput } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import type { SortState } from '@/stores/uiStore';
import { SortableColumnHeader } from '@/components/shared/SortableColumnHeader';
import { Thumbnail } from '@/components/shared/Thumbnail';
import { DisabledByVewportBadge } from '@/components/moderation/DisabledByVewportBadge';
import { mediaTypeLabelKey } from '@/lib/format-media';
import { useSignedMediaUrl } from '@/hooks/useSignedMediaUrl';
import {
  formatDimensions,
  formatDuration,
  isAlphaCapableMimeType,
  smallestOptimizedVariantUrl,
  useFormatBytes,
} from './format';

/**
 * Shared CSS-grid column template for the Details view's header + rows
 * (Phase 5, ADR 192). Previously an actual `<table>` — switched to a
 * grid-row layout so `WindowVirtualList` can host it: its virtualized items
 * are absolutely-positioned `<div>`s, which cannot legally be `<tr>` children
 * of a `<tbody>`. `MediaTableHeader` and `MediaTableRow` both apply this
 * EXACT class so columns never drift out of alignment between the two.
 * Widths mirror the old `table-fixed` column classes (`w-10`→2.5rem,
 * `w-16`→4rem, `w-24`→6rem, `w-28`→7rem, `w-32`→8rem); Name is the only
 * flexible column (`minmax(0,1fr)`, so `truncate` keeps working).
 */
export const MEDIA_TABLE_GRID_COLS =
  'grid-cols-[2.5rem_4rem_minmax(0,1fr)_6rem_6rem_7rem_8rem_8rem]';

/** Matches the old table's `min-w-[45rem]` — below that width long file
 *  names pushed the natural content width past the container (857px inside
 *  an 832px viewport at 1440), shoving row actions behind a horizontal
 *  scroll. The caller wraps header + virtualized rows in one
 *  `overflow-x-auto` region sized to this minimum so both scroll together. */
export const MEDIA_TABLE_MIN_WIDTH_CLASS = 'min-w-[45rem]';

interface MediaTableHeaderProps {
  allChecked: boolean;
  someChecked: boolean;
  onCheckAllChange?: (checked: boolean) => void;
  sort: SortState | null;
  onSort: (column: string) => void;
}

/** Column header row for the virtualized Details view. Rendered once by the
 *  page, above a `WindowVirtualList` of {@link MediaTableRow}s. */
export function MediaTableHeader({
  allChecked,
  someChecked,
  onCheckAllChange,
  sort,
  onSort,
}: MediaTableHeaderProps): JSX.Element {
  const tTable = useTranslations('media.table');
  return (
    <div
      data-testid="media-table-header"
      className={cn(
        'grid items-center gap-0 border-b border-border bg-bg-tertiary/40 px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-text-tertiary',
        MEDIA_TABLE_GRID_COLS,
      )}
    >
      <span className="flex items-center justify-center">
        <input
          type="checkbox"
          data-testid="media-table-check-all"
          aria-label={tTable('selectAllAria')}
          checked={allChecked}
          ref={(el) => {
            if (el) el.indeterminate = someChecked;
          }}
          onChange={(e) => onCheckAllChange?.(e.target.checked)}
          className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
        />
      </span>
      <span>{tTable('headerPreview')}</span>
      <SortableColumnHeader
        label={tTable('headerName')}
        column={'name' satisfies MediaSortField}
        sort={sort}
        onSort={onSort}
        className="min-w-0"
        testId="media-sort-name"
      />
      <SortableColumnHeader
        label={tTable('headerType')}
        column={'type' satisfies MediaSortField}
        sort={sort}
        onSort={onSort}
        testId="media-sort-type"
      />
      <SortableColumnHeader
        label={tTable('headerSize')}
        column={'size' satisfies MediaSortField}
        sort={sort}
        onSort={onSort}
        testId="media-sort-size"
      />
      <span>{tTable('headerDimensions')}</span>
      <span>{tTable('headerTags')}</span>
      <span className="text-right">{tTable('headerActions')}</span>
    </div>
  );
}

export interface MediaTableRowProps {
  asset: MediaAsset;
  onSelect?: (asset: MediaAsset) => void;
  onPreview?: (asset: MediaAsset) => void;
  onRename?: (asset: MediaAsset) => void;
  onDelete?: (asset: MediaAsset) => void;
  onCopyUrl?: (asset: MediaAsset) => void;
  onMove?: (asset: MediaAsset) => void;
  onTagClick?: (tag: string) => void;
  checked?: boolean;
  onCheckedChange?: (asset: MediaAsset, checked: boolean) => void;
}

/** One Details-view row, rendered by `WindowVirtualList` — a CSS-grid `<div>`
 *  matching {@link MediaTableHeader}'s column template, not a `<tr>`. */
export function MediaTableRow({
  asset,
  onSelect,
  onPreview,
  onRename,
  onDelete,
  onCopyUrl,
  onMove,
  onTagClick,
  checked = false,
  onCheckedChange,
}: MediaTableRowProps): JSX.Element {
  const tActions = useTranslations('media.actions');
  const tCard = useTranslations('media.card');
  const tStatus = useTranslations('media.statusBadge');
  const tTable = useTranslations('media.table');
  const tCommon = useTranslations('common');
  const fmtBytes = useFormatBytes();
  const isProcessing = asset.status === MediaAssetStatus.PROCESSING;
  const isFailed = asset.status === MediaAssetStatus.FAILED;
  const dims = formatDimensions(asset.width, asset.height);
  const dur = formatDuration(asset.duration);
  // Phase 6: refresh signed URLs before the 1 h TTL expires so a table
  // left open overnight still shows thumbnails after a navigate-back.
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
        'grid items-center gap-0 border-b border-border px-4 py-2 text-sm transition-colors hover:bg-bg-tertiary/40',
        MEDIA_TABLE_GRID_COLS,
        onSelect && 'cursor-pointer',
        checked && 'bg-accent-primary-muted/40',
      )}
      onClick={onSelect ? () => onSelect(asset) : undefined}
    >
      <span className="flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
        {onCheckedChange && (
          <input
            type="checkbox"
            data-testid="media-row-checkbox"
            aria-label={tCard('selectAriaLabel', { name: asset.fileName })}
            checked={checked}
            onChange={(e) => onCheckedChange(asset, e.target.checked)}
            className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
          />
        )}
      </span>
      <span className="flex items-center">
        <span className="h-10 w-14 overflow-hidden rounded bg-bg-tertiary">
          {isFailed ? (
            <div className="flex h-full w-full items-center justify-center text-status-error">
              <AlertCircle className="h-3.5 w-3.5" aria-hidden />
            </div>
          ) : isProcessing ? (
            <div className="flex h-full w-full items-center justify-center text-text-tertiary">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            </div>
          ) : signed.forbidden ? (
            <div
              className="flex h-full w-full items-center justify-center text-text-tertiary"
              data-testid="media-row-forbidden"
              title={tCard('unavailable')}
            >
              <Lock className="h-3.5 w-3.5" aria-hidden />
            </div>
          ) : (
            <Thumbnail
              // Match MediaCard's tier chain: a 40×56 row box never needs
              // the multi-MB original — prefer the smallest alpha-preserving
              // WebP variant, then the JPEG thumbnail, and only fall back to
              // the full original when neither exists. URLs (and the variant
              // manifest) come from useSignedMediaUrl so a long-idle table
              // still renders correctly after the 1 h TTL.
              src={
                isAlphaCapableMimeType(asset.mimeType) && asset.mediaType === MediaType.IMAGE
                  ? smallestOptimizedVariantUrl(signed.optimizedVariants) ??
                    signed.thumbnailUrl ??
                    signed.url
                  : signed.thumbnailUrl
              }
              alt=""
              fallbackIcon={ImageIcon}
              fallbackIconSize={14}
              className="h-full w-full"
              loading="lazy"
              imgTestId="media-card-thumb"
              alphaAware={isAlphaCapableMimeType(asset.mimeType)}
              imgClassName={
                isAlphaCapableMimeType(asset.mimeType)
                  ? 'h-full w-full object-contain'
                  : undefined
              }
            />
          )}
        </span>
      </span>
      <span className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-text-primary" title={asset.fileName}>
            {asset.fileName}
          </span>
          {asset.disabledAt != null && (
            <DisabledByVewportBadge
              hideIcon
              className="shrink-0"
              reason={asset.disabledReason ?? null}
            />
          )}
        </div>
        <div className="truncate text-xs text-text-tertiary">{asset.originalName}</div>
      </span>
      <span className="text-text-secondary">
        {tStatus(mediaTypeLabelKey(asset.mediaType))}
        {dur && (
          <span className="ml-1 text-text-tertiary">
            {tTable('durationSuffix', { duration: dur })}
          </span>
        )}
      </span>
      <span className="text-text-secondary">{fmtBytes(asset.fileSize)}</span>
      <span className="text-text-secondary">{dims ?? tTable('emptyDash')}</span>
      <span>
        {asset.tags.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {asset.tags.slice(0, 2).map((tag) =>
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
            {asset.tags.length > 2 && (
              <span className="text-3xs text-text-tertiary">
                {tCard('moreTags', { count: asset.tags.length - 2 })}
              </span>
            )}
          </div>
        ) : (
          <span className="text-text-tertiary">{tTable('emptyDash')}</span>
        )}
      </span>
      <span>
        <div className="flex justify-end gap-1">
          {onPreview && (
            <RowAction label={tActions('preview')} onClick={() => onPreview(asset)}>
              <Eye className="h-3.5 w-3.5" aria-hidden />
            </RowAction>
          )}
          {onCopyUrl && (
            <RowAction label={tActions('copyUrl')} onClick={() => onCopyUrl(asset)}>
              <Copy className="h-3.5 w-3.5" aria-hidden />
            </RowAction>
          )}
          {onMove && (
            <RowAction testId="media-row-move" label={tActions('moveToFolder')} onClick={() => onMove(asset)}>
              <FolderInput className="h-3.5 w-3.5" aria-hidden />
            </RowAction>
          )}
          {onRename && (
            <RowAction label={tActions('rename')} onClick={() => onRename(asset)}>
              <Pencil className="h-3.5 w-3.5" aria-hidden />
            </RowAction>
          )}
          {onDelete && (
            <RowAction testId="media-delete" label={tCommon('delete')} onClick={() => onDelete(asset)}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
            </RowAction>
          )}
        </div>
      </span>
    </div>
  );
}

interface RowActionProps {
  label: string;
  testId?: string;
  onClick: () => void;
  children: React.ReactNode;
}

function RowAction({ label, testId, onClick, children }: RowActionProps): JSX.Element {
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
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-bg-tertiary hover:text-text-primary"
    >
      {children}
    </button>
  );
}
