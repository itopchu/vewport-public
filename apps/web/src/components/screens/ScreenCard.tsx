'use client';

import { memo, useState, type ChangeEvent } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ChevronRight, Clock } from 'lucide-react';
import {
  type Screen,
  type ScreenStatus,
} from '@vewport/shared-types';
import { useScreen, useGroupsList, useScreensStore } from '@/stores/screensStore';
import {
  useBulkSelection,
  useBulkSelectionStore,
} from '@/stores/bulkSelectionStore';
import { assignGroup } from '@/lib/screens-api';
import { cn } from '@/lib/utils';
import { Select } from '@/components/shared/select';
import { Badge } from '@/components/shared/badge';
import {
  useScreenIsLive,
  useScreenDesigner,
} from '@/stores/livePreviewPresenceStore';
import { SampleBadge } from '@/components/onboarding/SampleBadge';
import { DisabledByVewportBadge } from '@/components/moderation/DisabledByVewportBadge';
import { StatusBadge } from './StatusBadge';
import { ScreenPreview } from './ScreenPreview';
import { useFormatRelativeTime } from './useFormatRelativeTime';

interface ScreenCardProps {
  screen: Screen;
  /** When provided, the status badge becomes clickable + filters the list. */
  onStatusClick?: (status: ScreenStatus) => void;
  /**
   * Denormalized name of the screen's bound playlist, resolved by the
   * parent list from the loaded playlists. When omitted/unknown the
   * "now playing" line falls back to the generic playlist label.
   */
  playlistName?: string | null;
}

/**
 * Mobile-only card representation of a screen for the screens list page.
 * The desktop list still uses ScreenListRow's responsive grid; this card
 * mirrors the Designs / Playlists card-stack pattern at small breakpoints.
 *
 * Visual classes mirror the shared <Card interactive> styling but the
 * outer element is a <Link> so the entire card is one keyboard target.
 */
function ScreenCardImpl({ screen, onStatusClick, playlistName }: ScreenCardProps): JSX.Element {
  const t = useTranslations('screens.screenItem');
  const formatRelativeTime = useFormatRelativeTime();
  // Live subscription so WS patches trigger re-render — same as ScreenListRow.
  const live = useScreen(screen.id);
  const current = live ?? screen;
  const groups = useGroupsList();
  const upsertScreen = useScreensStore((s) => s.upsertScreen);
  const [assigning, setAssigning] = useState(false);
  const isLive = useScreenIsLive(current.id);
  const designer = useScreenDesigner(current.id);

  // Bulk-selection — route-keyed store, shared with ScreenListRow.
  const selectedIds = useBulkSelection('screens');
  const toggleSelection = useBulkSelectionStore((s) => s.toggle);
  const selected = selectedIds.has(current.id);

  const handleAssignGroup = async (
    e: ChangeEvent<HTMLSelectElement>,
  ): Promise<void> => {
    const next = e.target.value === '' ? null : e.target.value;
    if (next === (current.currentGroupId ?? null)) return;
    setAssigning(true);
    try {
      const updated = await assignGroup(current.id, next);
      upsertScreen(updated);
    } catch {
      // Non-fatal: the select is bound to store state, so a failed
      // assignment just reverts on the next render.
    } finally {
      setAssigning(false);
    }
  };

  // Since Phase 7 all normal content resolves through a Playlist. The
  // playlist name is read from the live screen field (the server's single
  // source of truth, refreshed instantly by the `screen:content` socket
  // patch); the `playlistName` prop is the parent-passed fallback for the
  // initial render. Generic label, then empty-state, complete the chain.
  const resolvedPlaylistName = current.currentPlaylistName ?? playlistName ?? null;
  const nowPlayingLabel = current.currentPlaylistId
    ? (resolvedPlaylistName ?? t('nowPlayingPlaylist'))
    : t('nowPlayingNone');

  return (
    <Link
      href={`/screens/${current.slug}`}
      data-testid="screen-card"
      data-screen-id={current.id}
      className={cn(
        'group block rounded-lg border bg-[color:var(--surface-1)] p-4 transition-[border-color,box-shadow] duration-200 hover:shadow-[0_4px_12px_-4px_color-mix(in_oklch,var(--accent)_15%,transparent)] focus-visible:border-border-focus focus-visible:outline-none',
        selected
          ? 'border-accent-primary ring-2 ring-accent-primary-muted'
          : 'border-[color:var(--border-1)] hover:border-[color:var(--border-2)]',
        !current.enabled && 'opacity-55',
      )}
    >
      <div className="flex items-start gap-3">
        {/* Bulk-select checkbox — stops the card <Link> from navigating. */}
        <label
          className={cn(
            'flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded transition-opacity max-lg:h-11 max-lg:w-11',
            selected
              ? 'opacity-100'
              : 'opacity-100 lg:opacity-0 lg:focus-within:opacity-100 lg:group-hover:opacity-100',
          )}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <input
            type="checkbox"
            data-testid="screen-card-checkbox"
            checked={selected}
            onChange={(e) =>
              toggleSelection('screens', current.id, e.target.checked)
            }
            aria-label={t('selectAria', { name: current.name })}
            className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
          />
        </label>
        <ScreenPreview screen={current} size="sm" playlistName={resolvedPlaylistName} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate font-medium text-text-primary">
              {current.name}
            </p>
            {current.isSample && <SampleBadge hideIcon className="shrink-0" />}
            {current.moderationDisabledAt != null && (
              <DisabledByVewportBadge
                hideIcon
                className="shrink-0"
                reason={current.moderationDisabledReason ?? null}
              />
            )}
            {!current.enabled && (
              <Badge
                tone="neutral"
                size="xs"
                data-testid={'screen-disabled-badge-' + current.id}
                className="shrink-0 font-semibold uppercase tracking-wide"
              >
                {t('disabled')}
              </Badge>
            )}
            {isLive && (
              <Badge
                tone="error"
                size="xs"
                dot
                data-testid={'screen-live-pill-' + current.id}
                title={
                  designer
                    ? t('liveTitleWithUser', { name: designer.name })
                    : t('liveTitle')
                }
                className="shrink-0 font-semibold"
              >
                {t('livePill')}
              </Badge>
            )}
          </div>
          <p
            className="mt-0.5 truncate text-xs text-text-tertiary"
            data-testid={'screen-now-playing-' + current.id}
          >
            {nowPlayingLabel}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          <StatusBadge status={current.status} onClick={onStatusClick} disabled={!current.enabled} />
          <span className="inline-flex items-center gap-1 text-xs text-text-tertiary">
            <Clock className="h-3 w-3" aria-hidden />
            {formatRelativeTime(current.lastSeenAt)}
          </span>
        </div>
        <ChevronRight
          aria-hidden
          className="h-4 w-4 mt-0.5 shrink-0 text-text-tertiary"
        />
      </div>
      {/* Inline group assignment — stop the card <Link> from
          navigating when the operator uses the picker. */}
      <div
        className="mt-3"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <label className="sr-only" htmlFor={'screen-group-' + current.id}>
          {t('groupLabel', { name: current.name })}
        </label>
        <Select
          id={'screen-group-' + current.id}
          data-testid={'screen-group-select-' + current.id}
          value={current.currentGroupId ?? ''}
          disabled={assigning}
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => void handleAssignGroup(e)}
          className="h-auto truncate bg-bg-secondary px-2 py-1.5 text-xs text-text-secondary"
        >
          <option value="">{t('groupNone')}</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </Select>
      </div>
    </Link>
  );
}

/** Memoized — see {@link ScreenListRow}: keeps virtualized re-renders to the
 *  rows that actually changed. */
export const ScreenCard = memo(ScreenCardImpl);
