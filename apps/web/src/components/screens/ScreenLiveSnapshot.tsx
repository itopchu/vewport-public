'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import type { Screen } from '@vewport/shared-types';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import { ScreenPreview } from './ScreenPreview';
import { useFormatRelativeTime } from './useFormatRelativeTime';
import { cn } from '@/lib/utils';

interface ScreenLiveSnapshotProps {
  // `snapshot` is part of the shared Screen type now (optional/nullable on the
  // list path, always populated on the detail read). No local cast needed.
  screen: Screen;
  className?: string;
}

const STALE_AFTER_MS = 5 * 60 * 1000;

export function ScreenLiveSnapshot({
  screen,
  className,
}: ScreenLiveSnapshotProps): JSX.Element {
  const t = useTranslations('screens.detail.hero');
  const formatRelativeTime = useFormatRelativeTime();
  const snap = screen.snapshot ?? null;
  const aspect = useMemo(
    () => `${screen.resolutionW || 16} / ${screen.resolutionH || 9}`,
    [screen.resolutionW, screen.resolutionH],
  );
  const portrait = screen.orientation === ScreenOrientation.PORTRAIT;

  const updatedAtDate = snap?.updatedAt ? new Date(snap.updatedAt) : null;
  const isStale = Boolean(
    snap?.state === 'available' &&
      updatedAtDate &&
      Date.now() - updatedAtDate.getTime() > STALE_AFTER_MS,
  );

  // No real frame yet — fall back to the content-kind placeholder. The caption
  // is split into honest cases instead of a vague "coming soon":
  //  - nothing bound       → tell the operator to assign content.
  //  - bound but no frame  → we're waiting for the player to send one, and if
  //                          the screen isn't online, say the preview lands
  //                          once it comes online.
  if (!snap || snap.state === 'none' || !snap.signedUrl) {
    const hasContent = screen.currentPlaylistId !== null;
    const isOnline = screen.status === ScreenStatus.ONLINE;
    const caption = !hasContent
      ? t('snapshotNoContent')
      : isOnline
        ? t('snapshotPending')
        : t('snapshotOffline');
    return (
      <div className={cn('space-y-1.5', className)} data-snapshot-state="none">
        <ScreenPreview screen={screen} size="lg" />
        <p className="text-xs text-text-tertiary">{caption}</p>
      </div>
    );
  }

  if (snap.state === 'unavailable_iframe') {
    return (
      <PreviewFrame aspect={aspect} portrait={portrait} className={className} state="unavailable_iframe">
        <PreviewMessage primary={t('snapshotUnavailableIframe')} />
      </PreviewFrame>
    );
  }

  if (snap.state === 'unavailable_cors') {
    return (
      <PreviewFrame aspect={aspect} portrait={portrait} className={className} state="unavailable_cors">
        <PreviewMessage primary={t('snapshotPendingLivestream')} />
      </PreviewFrame>
    );
  }

  // available (possibly stale)
  return (
    <div className={cn('space-y-1.5', className)} data-snapshot-state={isStale ? 'stale' : 'fresh'}>
      <div
        className={cn(
          'overflow-hidden rounded-md border border-border bg-bg-tertiary',
          isStale && 'opacity-70',
        )}
        style={{ aspectRatio: aspect }}
      >
        {/* Low-res by design — server caps long-edge at 480px / JPEG q=0.7. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={snap.signedUrl}
          alt={t('snapshotAlt')}
          className="h-full w-full object-cover"
        />
      </div>
      <p className="text-xs text-text-tertiary">
        {isStale
          ? t('snapshotStale', { time: updatedAtDate ? formatRelativeTime(updatedAtDate.toISOString()) : '—' })
          : t('snapshotUpdated', { time: updatedAtDate ? formatRelativeTime(updatedAtDate.toISOString()) : '—' })}
      </p>
    </div>
  );
}

function PreviewFrame({
  aspect,
  portrait,
  className,
  state,
  children,
}: {
  aspect: string;
  portrait: boolean;
  className?: string;
  state: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <div
      data-snapshot-state={state}
      data-orientation={portrait ? 'portrait' : 'landscape'}
      className={cn(
        'overflow-hidden rounded-md border border-dashed border-border bg-bg-tertiary',
        className,
      )}
      style={{ aspectRatio: aspect }}
    >
      {children}
    </div>
  );
}

function PreviewMessage({ primary }: { primary: string }): JSX.Element {
  return (
    <div className="flex h-full w-full items-center justify-center px-3 py-2 text-center text-xs text-text-secondary">
      {primary}
    </div>
  );
}
