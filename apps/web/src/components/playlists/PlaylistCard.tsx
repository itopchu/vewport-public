'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ListVideo, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Composition, Playlist } from '@vewport/shared-types';
import { Card, CardContent } from '@/components/shared/card';
import { CompositionMiniPreview } from '@/components/compositions/CompositionMiniPreview';
import { SampleBadge } from '@/components/onboarding/SampleBadge';
import { useFormatRelativeTime } from '@/components/screens/useFormatRelativeTime';
import { getComposition } from '@/lib/compositions-api';
import {
  createTtlPromiseCache,
  observeOnceVisible,
  withPreviewGate,
} from '@/lib/lazy-preview';
import { getPlaylist } from '@/lib/playlists-api';
import {
  useBulkSelection,
  useBulkSelectionStore,
} from '@/stores/bulkSelectionStore';
import { cn } from '@/lib/utils';

/**
 * `${playlistId}@${updatedAt}` → the playlist's FIRST item's full
 * Composition (or null when the playlist is empty / unresolvable). The list
 * payload strips `items`, so the card resolves the first item lazily:
 * `getPlaylist` for the item order, then `getComposition` for the visual.
 * Keying on `updatedAt` means an edited playlist (reordered / new first
 * item) re-resolves, while scrolling a long list never re-fetches; the TTL
 * bounds staleness for edits that don't touch the playlist row itself.
 * Both fetches run through the shared preview gate so a big grid stays
 * within the app-wide concurrency budget.
 */
const firstCompositionCache = createTtlPromiseCache<Composition | null>();

function resolveFirstItemComposition(
  playlistId: string,
  updatedAt: string,
): Promise<Composition | null> {
  const key = playlistId + '@' + updatedAt;
  const cached = firstCompositionCache.get(key);
  if (cached) return cached;
  // Sequential gated calls (never nested — see withPreviewGate's contract).
  const p = withPreviewGate(() => getPlaylist(playlistId))
    .then((playlist) => {
      const first = [...playlist.items].sort(
        (a, b) => a.position - b.position,
      )[0];
      const compositionId = first?.compositionId;
      if (!compositionId) return null;
      return withPreviewGate(() => getComposition(compositionId));
    })
    .catch((): Composition | null => {
      // Allow a later retry if the fetch failed (e.g. transient network).
      firstCompositionCache.delete(key);
      return null;
    });
  firstCompositionCache.set(key, p);
  return p;
}

interface PlaylistCardPreviewProps {
  playlist: Playlist;
}

/**
 * The card's lead 16:9 visual: a STATIC render of the first item's
 * composition via {@link CompositionMiniPreview} — deliberately no
 * autoplay/cycling, so a grid of cards costs a couple of cached fetches
 * per card and zero animation work. Media-only first items render through
 * the mini-preview's media-thumbnail path; empty playlists (and the
 * resolving window) show the ListVideo glyph.
 */
function PlaylistCardPreview({ playlist }: PlaylistCardPreviewProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [composition, setComposition] = useState<Composition | null>(null);

  const { id, updatedAt, itemCount } = playlist;
  useEffect(() => {
    const node = hostRef.current;
    if (!node || itemCount === 0) return undefined;
    let active = true;
    const stopObserving = observeOnceVisible(node, () => {
      void resolveFirstItemComposition(id, updatedAt).then((resolved) => {
        if (active) setComposition(resolved);
      });
    });
    return (): void => {
      active = false;
      stopObserving();
    };
  }, [id, updatedAt, itemCount]);

  return (
    <div
      ref={hostRef}
      className="absolute inset-0"
      data-testid="playlist-card-preview"
    >
      {composition ? (
        <CompositionMiniPreview composition={composition} />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <ListVideo className="h-7 w-7 text-text-tertiary" aria-hidden />
        </div>
      )}
    </div>
  );
}

interface PlaylistCardProps {
  playlist: Playlist;
  /** Pre-formatted total length string (the page owns `formatLength` so
   *  Details and Icons stay byte-identical). */
  lengthLabel: string;
  onDelete: (id: string) => void;
}

/**
 * Icons-mode card for the Playlists list — the visual alternative to the
 * dense PlaylistRow. Leads with a 16:9 static preview of the first item's
 * composition (see {@link PlaylistCardPreview}), then the same data the
 * row shows (name, description, item count, total length, default
 * transition, updated time, delete affordance) as a dense meta strip.
 * Mirrors DesignCard's container conventions: flush preview, rounded,
 * bordered, hover accent, bg tokens, rem-based, keyboard reachable.
 */
export function PlaylistCard({
  playlist,
  lengthLabel,
  onDelete,
}: PlaylistCardProps): JSX.Element {
  const t = useTranslations('playlists');
  const tActions = useTranslations('playlists.actions');
  const tRow = useTranslations('playlists.row');
  const fmt = useFormatRelativeTime();
  const defaultMs = playlist.defaults.transition.durationMs;
  const defaultTransition = playlist.defaults.transition.type;

  const selectedIds = useBulkSelection('playlists');
  const toggleSelection = useBulkSelectionStore((s) => s.toggle);
  const selected = selectedIds.has(playlist.id);

  return (
    <Link
      href={'/playlists/' + playlist.id}
      data-testid="playlist-card"
      data-playlist-id={playlist.id}
      className="group block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-bg-primary"
    >
      <Card
        className={cn(
          'h-full overflow-hidden p-0 transition-colors',
          selected
            ? 'border-accent-primary ring-2 ring-accent-primary-muted'
            : 'hover:border-accent-primary',
        )}
      >
        <div className="relative aspect-video overflow-hidden bg-bg-tertiary">
          <PlaylistCardPreview playlist={playlist} />

          {/* Bulk-select checkbox — stops the card <Link> from navigating. */}
          <label
            className={cn(
              'absolute left-2 top-2 flex h-6 w-6 cursor-pointer items-center justify-center rounded bg-black/50 backdrop-blur transition-opacity max-lg:h-11 max-lg:w-11',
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
              data-testid="playlist-card-checkbox"
              checked={selected}
              onChange={(e) =>
                toggleSelection('playlists', playlist.id, e.target.checked)
              }
              aria-label={tRow('selectAria', { name: playlist.name })}
              className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
            />
          </label>

          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onDelete(playlist.id);
            }}
            // Touch has no hover, so an opacity-0/group-hover-only action is
            // unreachable on a phone. Mirror ScheduleRow: always visible below
            // `sm`, with the 44px touch floor (MOBILE.md §3).
            className="absolute right-2 top-2 inline-flex items-center justify-center rounded bg-black/50 p-1.5 text-white opacity-0 backdrop-blur transition hover:text-status-error focus-visible:opacity-100 group-hover:opacity-100 max-lg:h-11 max-lg:w-11 max-lg:opacity-100"
            title={tActions('delete')}
            data-testid={'playlist-delete-' + playlist.id}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>

        <CardContent className="flex flex-col gap-1 p-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <h3
              data-testid="playlist-card-name"
              className="truncate text-sm font-semibold text-text-primary"
            >
              {playlist.name}
            </h3>
            {playlist.isSample && <SampleBadge hideIcon />}
          </div>
          {playlist.description ? (
            <p className="line-clamp-1 text-xs text-text-tertiary">
              {playlist.description}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-text-tertiary">
            <span className="whitespace-nowrap tabular-nums text-text-secondary">
              {t('itemsPlural', { count: playlist.itemCount })}
              {' · '}
              {lengthLabel}
            </span>
            <span className="truncate">
              {t('transitionSummary', { type: defaultTransition, ms: defaultMs })}
            </span>
            <span className="ml-auto whitespace-nowrap">
              {fmt(playlist.updatedAt)}
            </span>
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}
