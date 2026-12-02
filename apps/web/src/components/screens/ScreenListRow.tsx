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

interface ScreenListRowProps {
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

function ScreenListRowImpl({ screen, onStatusClick, playlistName }: ScreenListRowProps): JSX.Element {
  const t = useTranslations('screens.screenItem');
  const formatRelativeTime = useFormatRelativeTime();
  // Live subscription so WS patches trigger re-render.
  const live = useScreen(screen.id);
  const current = live ?? screen;
  const groups = useGroupsList();
  const upsertScreen = useScreensStore((s) => s.upsertScreen);
  const [assigning, setAssigning] = useState(false);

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
      // Non-fatal: the select is bound to the store value, so a
      // failed assignment just reverts on the next render.
    } finally {
      setAssigning(false);
    }
  };
  // Session 7.2 Track C — cross-app live-preview indicator. The LIVE
  // pill renders only when another (or this) designer has an active
  // preview session against this screen.
  const isLive = useScreenIsLive(current.id);
  const designer = useScreenDesigner(current.id);

  // Bulk-selection: checkbox state lives in the route-keyed store so
  // the sticky <BulkActionBar> sees it without prop-drilling.
  const selectedIds = useBulkSelection('screens');
  const toggleSelection = useBulkSelectionStore((s) => s.toggle);
  const selected = selectedIds.has(current.id);

  // What's currently bound, for the inline "now playing" subtitle under the
  // name. Since Phase 7 all normal content resolves through a Playlist. The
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
      data-testid="screen-row"
      data-screen-id={current.id}
      className={cn(
        'group relative grid grid-cols-[auto_auto_2fr_1fr_1fr_1fr_auto] items-center gap-4 border-b border-border px-4 py-3 text-sm transition-colors hover:bg-bg-tertiary focus-visible:bg-bg-tertiary focus-visible:outline-none',
        !current.enabled && 'opacity-55',
        selected && 'bg-accent-primary-muted/30',
      )}
    >
      {/* Bulk-select checkbox. Stops the row <Link> from navigating. */}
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
          data-testid="screen-row-checkbox"
          checked={selected}
          onChange={(e) => toggleSelection('screens', current.id, e.target.checked)}
          aria-label={t('selectAria', { name: current.name })}
          className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
        />
      </label>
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
          className="pointer-events-none absolute right-12 top-1/2 -translate-y-1/2 font-semibold"
        >
          {t('livePill')}
        </Badge>
      )}
      <ScreenPreview screen={current} size="xs" playlistName={resolvedPlaylistName} />
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <p className="truncate font-medium text-text-primary">{current.name}</p>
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
        </div>
        <p
          className="truncate text-xs text-text-tertiary"
          data-testid={'screen-now-playing-' + current.id}
        >
          {nowPlayingLabel}
        </p>
      </div>
      <div>
        <StatusBadge status={current.status} onClick={onStatusClick} disabled={!current.enabled} />
      </div>
      <div className="inline-flex items-center gap-1.5 text-text-secondary">
        <Clock aria-hidden className="h-3.5 w-3.5 text-text-tertiary" />
        <span className="whitespace-nowrap">{formatRelativeTime(current.lastSeenAt)}</span>
      </div>
      {/* Inline group assignment — stop the row <Link> from
          navigating when the operator uses the picker. */}
      <div
        className="min-w-0"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <Select
          aria-label={t('groupLabel', { name: current.name })}
          data-testid={'screen-group-select-' + current.id}
          value={current.currentGroupId ?? ''}
          disabled={assigning}
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => void handleAssignGroup(e)}
          className="h-auto max-w-[10rem] truncate bg-bg-secondary px-2 py-1 text-xs text-text-secondary"
        >
          <option value="">{t('groupNone')}</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </Select>
      </div>
      <div className="inline-flex items-center justify-end text-text-tertiary">
        <ChevronRight className="h-4 w-4" aria-hidden />
      </div>
    </Link>
  );
}

/**
 * Memoized so that, inside the virtualized list, a re-render of the page (e.g. a
 * newly loaded page or a status tick on a *different* screen) does not re-run
 * every visible row's render — only rows whose `screen` reference actually
 * changed. The live per-screen value still flows in via the internal
 * `useScreen` subscription.
 */
export const ScreenListRow = memo(ScreenListRowImpl);
