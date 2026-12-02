'use client';

import { useState } from 'react';
import { notify } from '@/lib/notify';
import { Image as ImageIcon, Lock, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { MediaType, type MediaAsset } from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { Thumbnail } from '@/components/shared/Thumbnail';
import { reprocessMedia } from '@/lib/media-api';
import { mediaTypeLabelKey } from '@/lib/format-media';
import { cn } from '@/lib/utils';
import { useSignedMediaUrl } from '@/hooks/useSignedMediaUrl';
import {
  formatDimensions,
  formatDuration,
  isAlphaCapableMimeType,
  useFormatBytes,
} from './format';

interface MediaPreviewModalProps {
  asset: MediaAsset | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface VariantRow {
  format: 'webp' | 'avif';
  width: number;
  storageKey: string;
}

/**
 * Track B (Session 6.8) — operator surface for the image optimizer.
 *
 * Lists every (format, width) pair recorded in `optimizedVariants` so
 * an operator can confirm what the worker actually authored. When the
 * manifest is null/empty (legacy rows, non-images, sources <480 px),
 * the same Reprocess button is offered with an empty-state caption.
 */
function flattenVariants(asset: MediaAsset): VariantRow[] {
  const variants = asset.optimizedVariants;
  if (!variants) return [];
  const rows: VariantRow[] = [];
  const formats: Array<{ format: 'webp' | 'avif'; map?: Partial<Record<number, string>> }> = [
    { format: 'webp', map: variants.webp },
    { format: 'avif', map: variants.avif },
  ];
  for (const { format, map } of formats) {
    if (!map) continue;
    for (const [widthRaw, storageKey] of Object.entries(map)) {
      if (typeof storageKey !== 'string' || storageKey.length === 0) continue;
      rows.push({ format, width: Number(widthRaw), storageKey });
    }
  }
  // Stable order: format then ascending width — predictable for QA + screenshots.
  rows.sort((a, b) => (a.format === b.format ? a.width - b.width : a.format.localeCompare(b.format)));
  return rows;
}

export function MediaPreviewModal({ asset, open, onOpenChange }: MediaPreviewModalProps): JSX.Element | null {
  const tPreview = useTranslations('media.preview');
  const tStatus = useTranslations('media.statusBadge');
  const tCard = useTranslations('media.card');
  const fmtBytes = useFormatBytes();
  const [reprocessing, setReprocessing] = useState(false);

  // Phase 6: keep the preview URL fresh. Modal frequently lingers open
  // for the variants-inspect workflow; without refresh the <img> or
  // <video> 403s after the 1 h TTL with no operator-facing signal.
  const signed = useSignedMediaUrl(asset?.id ?? null, {
    initialUrl: asset?.url ?? null,
    initialThumbnailUrl: asset?.thumbnailUrl ?? null,
    enabled: open,
  });

  if (!asset) return null;
  const dims = formatDimensions(asset.width, asset.height);
  const dur = formatDuration(asset.duration);
  const variantRows = flattenVariants(asset);
  const isImage = asset.mediaType === MediaType.IMAGE;

  async function handleReprocess(): Promise<void> {
    if (!asset || reprocessing) return;
    setReprocessing(true);
    try {
      const result = await reprocessMedia(asset.id);
      notify.success(tPreview('toastReprocessQueued', { jobId: result.jobId }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : tPreview('toastUnknownError');
      notify.error(tPreview('toastReprocessFailed', { error: message }));
    } finally {
      setReprocessing(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle data-testid="media-preview-title">{asset.fileName}</DialogTitle>
          <DialogDescription>
            {tStatus(mediaTypeLabelKey(asset.mediaType))} · {fmtBytes(asset.fileSize)}
            {dims && <> · {dims}</>}
            {dur && <> · {dur}</>}
          </DialogDescription>
        </DialogHeader>
        <div
          className={cn(
            'flex max-h-[70vh] items-center justify-center overflow-hidden rounded-md',
            // Solid black backdrop for video + opaque images; the
            // Thumbnail itself paints the checkerboard for alpha-
            // capable assets, so the outer wrapper goes transparent
            // there to let the pattern through.
            isImage && isAlphaCapableMimeType(asset.mimeType)
              ? 'bg-transparent'
              : 'bg-black',
          )}
        >
          {signed.forbidden ? (
            <div
              className="flex h-64 w-full flex-col items-center justify-center gap-2 text-text-tertiary"
              data-testid="media-preview-forbidden"
            >
              <Lock className="h-8 w-8" aria-hidden />
              <span className="text-sm">{tCard('unavailable')}</span>
            </div>
          ) : asset.mediaType === MediaType.VIDEO ? (
            <video
              // Phase 6: signed.url refreshes 60 s before the 1 h TTL.
              // If a video was paused mid-preview the new URL points
              // at the same object so playback resumes seamlessly on
              // the browser side; only the signature segment changes.
              src={signed.url ?? undefined}
              controls
              className="max-h-[70vh] w-full"
              data-testid="media-preview-video"
            />
          ) : asset.mediaType === MediaType.AUDIO ? (
            <audio
              // Audio has no thumbnail/variants — play it inline with the
              // native controls. signed.url refreshes before the 1 h TTL
              // just like the video branch.
              src={signed.url ?? undefined}
              controls
              aria-label={tPreview('audioAriaLabel')}
              className="w-full max-w-xl px-6"
              data-testid="media-preview-audio"
            />
          ) : (
            <Thumbnail
              src={signed.url}
              alt={asset.fileName}
              fallbackIcon={ImageIcon}
              fallbackIconSize={48}
              className="max-h-[70vh] w-auto max-w-full bg-transparent"
              imgClassName="max-h-[70vh] w-auto max-w-full object-contain"
              imgTestId="media-preview-image"
              alphaAware={isAlphaCapableMimeType(asset.mimeType)}
            />
          )}
        </div>
        {asset.tags.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {asset.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-full bg-bg-tertiary px-2.5 py-0.5 text-xs font-medium text-text-secondary"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
        {isImage && (
          <section
            className="space-y-3 rounded-lg border border-border bg-bg-secondary p-4"
            data-testid="media-optimized-variants"
          >
            <header className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-text-primary">{tPreview('variantsHeading')}</h3>
                <p className="text-xs text-text-tertiary">{tPreview('variantsDescription')}</p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleReprocess}
                disabled={reprocessing}
                data-testid="media-reprocess-button"
              >
                <RefreshCw className={`h-4 w-4 ${reprocessing ? 'animate-spin' : ''}`} aria-hidden />
                {reprocessing ? tPreview('variantsQueuing') : tPreview('variantsReprocess')}
              </Button>
            </header>
            {variantRows.length === 0 ? (
              <p
                className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-text-tertiary"
                data-testid="media-variants-empty"
              >
                {tPreview('variantsEmpty')}
              </p>
            ) : (
              <ul className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4" data-testid="media-variants-list">
                {variantRows.map((row) => (
                  <li
                    key={row.format + ':' + String(row.width)}
                    className="flex items-center justify-between gap-2 rounded-md bg-bg-tertiary px-2.5 py-1.5"
                    title={row.storageKey}
                  >
                    <span className="font-mono uppercase text-text-secondary">{row.format}</span>
                    <span className="text-text-primary">
                      {tPreview('variantWidthLabel', { width: row.width })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
