'use client';

import { ListMusic, MonitorOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Screen } from '@vewport/shared-types';
import { ScreenOrientation } from '@vewport/shared-types';
import { cn } from '@/lib/utils';

type Size = 'xs' | 'sm' | 'md' | 'lg';

interface ScreenPreviewProps {
  screen: Screen;
  /** Denormalized playlist name; falls back to a generic label when unknown. */
  playlistName?: string | null;
  /** Display size — drives width + label visibility. */
  size?: Size;
  /** Optional className on the outer frame (e.g. for fixed widths). */
  className?: string;
}

const WIDTH_CLASS: Record<Size, string> = {
  xs: 'w-12',
  sm: 'w-16',
  md: 'w-28',
  lg: 'w-full',
};

/**
 * Aspect-ratio framed thumbnail showing what a screen is currently
 * displaying. When the snapshot pipeline has committed a real low-res
 * frame (`snapshot.state` is `available`/`stale` with a signed URL) the
 * actual frame is rendered, filling the aspect-ratio box. Otherwise it
 * falls back to a typed placeholder with content kind + label. Used in the
 * screen list, screen detail hero, and settings hero so the operator can
 * verify the binding at a glance.
 */
export function ScreenPreview({
  screen,
  playlistName,
  size = 'md',
  className,
}: ScreenPreviewProps): JSX.Element {
  const t = useTranslations('screens.preview');
  const w = screen.resolutionW || 16;
  const h = screen.resolutionH || 9;
  const aspect = `${w} / ${h}`;
  const portrait = screen.orientation === ScreenOrientation.PORTRAIT;

  const content = resolveContent(screen);
  const label =
    content.kind === 'playlist' ? (playlistName ?? t('playlist')) : t('none');

  // Real low-res frame from the snapshot pipeline, when present. The list
  // endpoint only hydrates a signed URL for `available`/`stale` rows; every
  // other state falls through to the icon placeholder below.
  const snapshot = screen.snapshot ?? null;
  const hasFrame =
    snapshot !== null &&
    (snapshot.state === 'available' || snapshot.state === 'stale') &&
    typeof snapshot.signedUrl === 'string' &&
    snapshot.signedUrl.length > 0;
  const isStale = hasFrame && snapshot?.state === 'stale';

  if (hasFrame && snapshot) {
    return (
      <div
        data-testid="screen-preview"
        data-content-kind={content.kind}
        data-orientation={portrait ? 'portrait' : 'landscape'}
        data-snapshot-state={snapshot.state}
        role="img"
        aria-label={t('aria', { kind: content.kind, label })}
        className={cn(
          'shrink-0 overflow-hidden rounded-md border border-border bg-bg-tertiary',
          isStale && 'opacity-70',
          WIDTH_CLASS[size],
          className,
        )}
        style={{ aspectRatio: aspect }}
      >
        {/* Low-res by design — server caps the long edge / JPEG quality. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={snapshot.signedUrl ?? undefined}
          alt={t('aria', { kind: content.kind, label })}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  const Icon = content.Icon;
  const iconSize =
    size === 'xs' ? 'h-3 w-3' : size === 'sm' ? 'h-4 w-4' : size === 'md' ? 'h-5 w-5' : 'h-8 w-8';
  const showLabel = size === 'md' || size === 'lg';

  return (
    <div
      data-testid="screen-preview"
      data-content-kind={content.kind}
      data-orientation={portrait ? 'portrait' : 'landscape'}
      role="img"
      aria-label={t('aria', { kind: content.kind, label })}
      className={cn(
        'shrink-0 overflow-hidden rounded-md border bg-bg-tertiary',
        content.kind === 'none' ? 'border-dashed border-border' : 'border-border',
        WIDTH_CLASS[size],
        className,
      )}
      style={{ aspectRatio: aspect }}
    >
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-1.5 py-1 text-text-tertiary">
        <Icon className={iconSize} aria-hidden />
        {showLabel && (
          <span
            className={cn(
              'line-clamp-2 text-center leading-tight text-text-secondary',
              size === 'lg' ? 'text-xs' : 'text-[0.65rem]',
            )}
          >
            {label}
          </span>
        )}
      </div>
    </div>
  );
}

type ContentKind = 'playlist' | 'none';

interface ResolvedContent {
  kind: ContentKind;
  Icon: typeof ListMusic;
}

// Since Phase 7 a screen's normal content always resolves through a Playlist
// (single designs / livestreams are auto-wrapped one-item playlists), so the
// thumbnail only distinguishes "has a playlist" from "no content".
function resolveContent(screen: Screen): ResolvedContent {
  if (screen.currentPlaylistId) return { kind: 'playlist', Icon: ListMusic };
  return { kind: 'none', Icon: MonitorOff };
}
