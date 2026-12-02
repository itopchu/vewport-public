'use client';

/**
 * One-click download button for a preview recording row.
 *
 * The detail page can render `<a href={presignedUrl} download>` because
 * it already holds the presigned playback URL (it fetches it eagerly to
 * power the `<video>`). A list row does NOT pre-fetch a presigned URL
 * per row — that would be N round-trips on every page load. Instead
 * this button fetches the presigned URL lazily on click, then triggers
 * the browser download via a synthesised `<a download>` element.
 *
 * Why this matters: recordings are auto-deleted after a per-plan
 * retention window. Surfacing Download on the list row (not only the
 * detail page) lets a user grab an expiring recording in one click,
 * straight from the "Auto-deletes soon" warning.
 */

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Download, Loader2 } from 'lucide-react';
import { notify } from '@/lib/notify';
import type { PreviewRecording } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { getRecordingPlaybackUrl } from '@/lib/recordings-api';
import { formatErrorMessage } from '@/lib/utils';

/**
 * Derive a filesystem-safe download name from the recording. Mirrors
 * `safeFileName` on the detail page so a recording downloaded from the
 * list and from the detail page lands with the same name.
 */
export function recordingDownloadName(recording: PreviewRecording): string {
  const cleaned = recording.name
    .trim()
    .replace(/[^\w.\-\s]/g, '')
    .replace(/\s+/g, '-')
    .toLowerCase();
  const base = cleaned.length > 0 ? cleaned : 'recording-' + recording.id;
  const ext = recording.mimeType?.includes('mp4') ? 'mp4' : 'webm';
  return base + '.' + ext;
}

interface RecordingDownloadButtonProps {
  recording: PreviewRecording;
  /** `'icon'` renders just the glyph (dense table cell); `'full'` adds a label. */
  appearance?: 'icon' | 'full';
  testId?: string;
}

/**
 * Trigger a browser download for `url` under `fileName` via a
 * synthesised, click-then-discard `<a download>`. Kept out of the
 * component body so the click handler stays readable.
 */
function triggerBrowserDownload(url: string, fileName: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

export function RecordingDownloadButton({
  recording,
  appearance = 'icon',
  testId,
}: RecordingDownloadButtonProps): JSX.Element {
  const t = useTranslations('recordings');
  const [isFetching, setIsFetching] = useState<boolean>(false);

  const handleDownload = async (): Promise<void> => {
    if (isFetching) return;
    setIsFetching(true);
    try {
      const playback = await getRecordingPlaybackUrl(recording.id);
      triggerBrowserDownload(playback.url, recordingDownloadName(recording));
    } catch (err: unknown) {
      notify.error(
        t('actions.download') + ': ' + formatErrorMessage(err),
      );
    } finally {
      setIsFetching(false);
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={t('actions.downloadAria', { name: recording.name })}
      title={t('actions.download')}
      data-testid={testId ?? 'recording-download-' + recording.id}
      disabled={isFetching}
      onClick={() => {
        void handleDownload();
      }}
    >
      {isFetching ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      ) : (
        <Download className="h-4 w-4" aria-hidden />
      )}
      {appearance === 'full' ? (
        <span>
          {isFetching
            ? t('actions.preparingDownload')
            : t('actions.download')}
        </span>
      ) : null}
    </Button>
  );
}
