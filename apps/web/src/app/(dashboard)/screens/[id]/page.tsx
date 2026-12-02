'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { notify } from '@/lib/notify';
import {
  AlertTriangle,
  CalendarClock,
  ExternalLink,
  Loader2,
  Monitor,
  Plus,
  Siren,
  Sliders,
  Sparkles,
} from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { ScreenOrientation } from '@vewport/shared-types';
import type {
  Screen,
  Playlist,
  ScreenNowPlaying,
  Design,
} from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Select } from '@/components/shared/select';
import { FormField } from '@/components/shared/form-field';
import { Alert } from '@/components/shared/alert';
import { CollapsibleSection } from '@/components/shared/collapsible-section';
import { HelpHint } from '@/components/shared/HelpHint';
import { getScreen, getNowPlaying } from '@/lib/screens-api';
import {
  addPlaylistItem,
  assignPlaylistToScreen,
  createPlaylist,
} from '@/lib/playlists-api';
import { playlistsKeys, usePlaylistsList } from '@/hooks/usePlaylists';
import { isSystemDesign, listDesigns } from '@/lib/designs-api';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { useScreensStore } from '@/stores/screensStore';
import { useAuthStore } from '@/stores/authStore';
import {
  useNowPlayingLiveStore,
  useLiveNowPlayingPatch,
  useNowPlayingRefetchNonce,
} from '@/stores/nowPlayingLiveStore';
import { cn } from '@/lib/utils';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { aspectLabel } from '@/lib/aspect-ratio';
import { Badge } from '@/components/shared/badge';
import { StatusBadge } from '@/components/screens/StatusBadge';
import { useFormatRelativeTime } from '@/components/screens/useFormatRelativeTime';
import { formatDuration } from '@/components/media/format';
import { PairingAccessCard } from '@/components/screens/PairingAccessCard';
import { ScreenClaimDevicePrompt } from '@/components/screens/ScreenClaimDevicePrompt';
import { RecentIssuesPanel } from '@/components/screens/RecentIssuesPanel';
import { RecordScreenButton } from '@/components/screens/RecordScreenButton';
import { ScreenLiveSnapshot } from '@/components/screens/ScreenLiveSnapshot';
import { useScreenDetail } from '@/components/screens/ScreenDetailProvider';
import { useScreenDiagnostics } from '@/hooks/useScreenDiagnostics';
import { isScreenPaired } from '@/lib/screen-status';

/** Matches the `/playlists` list page so both share one cache entry. */
const PLAYLIST_PAGE_SIZE = 100;

/** Stable empty identity for the pre-load / failed-load render. */
const NO_PLAYLISTS: readonly Playlist[] = [];

/**
 * Screen detail → Overview: "what is on this screen right now", plus the one
 * place to change it. Content and Overview were merged into a single default
 * surface because both answered that same question — the playlist binding
 * lives inside the Now Playing card and the express path demotes once content
 * exists.
 *
 * The screen is fetched once by `[id]/layout.tsx` and read from context here.
 * This page never calls `useScreenQuery`, so moving between Overview and the
 * settings sub-pages does not refire it — and the playlist list is a cached
 * cluster read for the same reason, since this PAGE (unlike the layout) does
 * remount on every sub-nav hop.
 */
export default function ScreenOverviewPage(): JSX.Element {
  const { screen, orgSlug, refreshScreen, openRegenerate } = useScreenDetail();
  const t = useTranslations('screens');
  const getErrorMessage = useErrorMessage();
  const orgId = useAuthStore((s) => s.activeOrgId);
  const queryClient = useQueryClient();

  // Playlists power the assign dropdown inside the Now Playing card. This is a
  // cross-cluster read (Playlists own this surface), and it stays a PAGE-level
  // concern because Overview is the only surface that binds content — but it
  // must go through the Playlists cluster's cached list hook, not a local
  // effect-fetch. Unlike the layout, this page IS remounted on every route
  // change, so an effect-fetch refired `GET /playlists?pageSize=100` on each
  // Overview ↔ Settings hop and blanked the dropdown mid-flight while the
  // array rebuilt. `usePlaylistsList` carries the same 30s staleTime as the
  // screen query, so a round trip now serves from cache; the key is shared
  // with `/playlists`, so arriving from that list costs no request at all.
  const { data: playlistsData } = usePlaylistsList({ pageSize: PLAYLIST_PAGE_SIZE });
  // Query data is undefined until the first load resolves — a module-level
  // constant keeps that first render from handing `OverviewTab` a fresh array
  // identity on every pass. A failed load lands here too, which is the same
  // non-fatal outcome as before: the dropdown shows its "no playlists" empty
  // state and the rest of the screen still renders.
  const playlists = playlistsData ?? NO_PLAYLISTS;

  // The express path mints a playlist through the raw API rather than the
  // Playlists cluster's own mutation hooks, so seed the freshly-returned row
  // straight into the cached list. `setQueryData` (not `invalidateQueries`)
  // because the row is already authoritative and the dropdown has to show it
  // immediately — the same instant feedback the old local-state prepend gave,
  // now without a refetch.
  const handlePlaylistCreated = (playlist: Playlist): void => {
    queryClient.setQueryData<Playlist[]>(
      playlistsKeys.list(orgId, { pageSize: PLAYLIST_PAGE_SIZE }),
      (prev) => [playlist, ...(prev ?? []).filter((p) => p.id !== playlist.id)],
    );
  };

  // Content-first "Claim device": re-fetch the screen FIRST to confirm it
  // isn't already paired (the status can race — a device may have claimed
  // it from another tab / the legacy code flow since this page loaded). Only
  // open the shared pairing modal when the fresh copy is still unpaired;
  // otherwise resync the store so the (now stale) claim affordance hides.
  // The modal itself is owned by the layout, so this reaches it through the
  // context action rather than local state.
  const handleClaimDevice = (): void => {
    void getScreen(screen.id)
      .then((fresh) => {
        useScreensStore.getState().upsertScreen(fresh);
        if (isScreenPaired(fresh)) {
          notify.info(t('detail.toast.alreadyPaired'));
          return;
        }
        openRegenerate();
      })
      .catch((err: unknown) => notify.error(getErrorMessage(err)));
  };

  return (
    <OverviewTab
      screen={screen}
      orgSlug={orgSlug}
      playlists={playlists}
      onPlaylistCreated={handlePlaylistCreated}
      onClaimDevice={handleClaimDevice}
      onRegenerate={openRegenerate}
      onUnlocked={refreshScreen}
    />
  );
}

/**
 * Express "put something on this screen" — the one-step first-value path
 * for non-technical operators. Picks a Design and, server-side, wraps it
 * in a single-placement composition (the `addPlaylistItem` `designId`
 * arm), drops THAT into a fresh one-item playlist, and assigns the
 * playlist to this screen — collapsing the Media→Design→Composition→
 * Playlist→assign chain into one dialog.
 */
function ExpressPutOnScreenDialog({
  screen,
  open,
  onOpenChange,
  onAssigned,
}: {
  screen: Screen;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAssigned: (playlist: Playlist) => void;
}): JSX.Element {
  const t = useTranslations('screens.detail.express');
  const tCommon = useTranslations('common');
  const getErrorMessage = useErrorMessage();
  const router = useRouter();

  const [designs, setDesigns] = useState<Design[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Lazy-load the org's designs the first time the dialog opens.
  useEffect(() => {
    if (!open) {
      setSelectedId(null);
      setSubmitting(false);
      return;
    }
    if (designs !== null || loading) return;
    setLoading(true);
    setLoadError(null);
    listDesigns({ pageSize: 100 })
      // Hide system/internal designs (the `__gap__` blank slide) so the
      // picker — and its "you don't have any designs" empty state —
      // matches the customer-facing Designs list.
      .then((page) => setDesigns(page.data.filter((d) => !isSystemDesign(d))))
      .catch((err: unknown) => setLoadError(getErrorMessage(err)))
      .finally(() => setLoading(false));
  }, [open, designs, loading, getErrorMessage]);

  const handleSubmit = async (): Promise<void> => {
    if (!selectedId || submitting) return;
    const design = (designs ?? []).find((d) => d.id === selectedId);
    if (!design) return;
    setSubmitting(true);
    try {
      // 1) one-item playlist, 2) the design (server auto-wraps it in a
      // single-placement composition), 3) point this screen at it.
      const playlist = await createPlaylist({ name: design.name });
      await addPlaylistItem(playlist.id, { designId: design.id });
      const res = (await assignPlaylistToScreen(screen.id, playlist.id)) as
        | { data?: Screen }
        | Screen;
      const next = (res as { data?: Screen }).data ?? (res as Screen);
      useScreensStore.getState().upsertScreen(next);
      onAssigned(playlist);
      notify.success(t('success', { name: design.name }));
      onOpenChange(false);
    } catch (err: unknown) {
      notify.error(t('failed', { reason: getErrorMessage(err) }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" data-testid="screen-express-dialog">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-text-tertiary">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            {t('loading')}
          </div>
        ) : loadError ? (
          <Alert variant="error">{loadError}</Alert>
        ) : designs && designs.length === 0 ? (
          <div className="space-y-3 rounded-md border border-border bg-bg-tertiary/40 px-3 py-6 text-center">
            <p className="text-sm text-text-tertiary">{t('empty')}</p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => router.push('/designs')}
            >
              <Plus className="h-4 w-4" aria-hidden />
              {t('emptyCta')}
            </Button>
          </div>
        ) : (
          <ul
            className="max-h-[18rem] space-y-1.5 overflow-y-auto"
            data-testid="screen-express-design-list"
          >
            {(designs ?? []).map((design) => (
              <li key={design.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(design.id)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors',
                    selectedId === design.id
                      ? 'border-accent-primary bg-accent-primary/10'
                      : 'border-border bg-bg-tertiary/40 hover:border-border-strong hover:bg-bg-tertiary',
                  )}
                  data-testid={`screen-express-design-${design.id}`}
                >
                  <span
                    aria-hidden
                    className="flex h-10 w-16 shrink-0 items-center justify-center overflow-hidden rounded border border-border bg-bg-secondary"
                  >
                    {design.thumbnailUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={design.thumbnailUrl}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <Sparkles className="h-4 w-4 text-text-tertiary" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary">
                    {design.name}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            {tCommon('cancel')}
          </Button>
          <Button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={!selectedId || submitting}
            data-testid="screen-express-submit"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                {t('submitting')}
              </>
            ) : (
              t('submit')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// =============================================================================
// Overview tab — merged Content + Overview (one default tab)
// =============================================================================

interface OverviewTabProps {
  screen: Screen;
  orgSlug: string | undefined;
  /** Assignable playlists for the immediate-save select in the hero card.
   *  Read-only: it is TanStack cache data, never mutated in place. */
  playlists: readonly Playlist[];
  /** Called when the express path mints a new playlist so the parent can add
   *  it to the assignable list (and the dropdown can show it immediately). */
  onPlaylistCreated: (playlist: Playlist) => void;
  /** Open the shared pairing modal to claim a device for this screen. The
   *  parent re-fetches the screen first to guard the status race, so this
   *  affordance never opens against an already-paired screen. */
  onClaimDevice: () => void;
  onRegenerate: () => void;
  onUnlocked: () => void;
}

function OverviewTab({
  screen,
  orgSlug,
  playlists,
  onPlaylistCreated,
  onClaimDevice,
  onRegenerate,
  onUnlocked,
}: OverviewTabProps): JSX.Element {
  const t = useTranslations('screens');
  const tHelp = useTranslations('help');
  const locale = useLocale();
  const [expressOpen, setExpressOpen] = useState(false);
  const {
    diagnostics,
    loading: diagnosticsLoading,
    error: diagnosticsError,
  } = useScreenDiagnostics(screen.id);
  const meta = screen.metadata ?? {};
  const deviceModel = typeof meta.deviceModel === 'string' ? meta.deviceModel : null;
  const osVersion = typeof meta.osVersion === 'string' ? meta.osVersion : null;
  const appVersion = typeof meta.appVersion === 'string' ? meta.appVersion : null;
  const dateFmt = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }),
    [locale],
  );
  const orientationKey = screen.orientation === ScreenOrientation.LANDSCAPE ? 'landscape' : 'portrait';

  const hasIssues = !diagnosticsLoading && !diagnosticsError && diagnostics.length > 0;
  const hasPlaylist = Boolean(screen.currentPlaylistId);

  return (
    <div className="flex flex-col gap-4" data-testid="screen-overview-tab">
      {/* Now Playing — preview + live playback position + the playlist
          binding (immediate save). Permanent (not foldable): this is the
          answer to "what is on the screen right now" AND the one place to
          change it. Polls the resolver every 5s for source + page position. */}
      <NowPlayingCard
        screen={screen}
        playlists={playlists}
        onExpressOpen={() => setExpressOpen(true)}
      />

      {/* Content-first claim: this screen has content but no device bound
          yet. Self-gates (renders null) unless unpaired + playlist assigned. */}
      <ScreenClaimDevicePrompt screen={screen} onClaimDevice={onClaimDevice} />

      {/* Express first-value path: FULL card only while nothing is assigned
          (the empty state); once content exists it demotes to the compact
          button beside the playlist select in the hero card. */}
      {!hasPlaylist && (
        <div
          className="rounded-md border border-accent-primary/30 bg-accent-primary-muted/10 p-3"
          data-testid="screen-express-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-sm font-medium text-text-primary">
                {t('detail.settings.content.expressTitle')}
                <HelpHint
                  testId="screen-content-help"
                  label={tHelp('hints.screenContent.label')}
                  title={tHelp('hints.screenContent.title')}
                  text={tHelp('hints.screenContent.body')}
                  learnMoreHref="/help#screens"
                  learnMoreLabel={tHelp('learnMore')}
                />
              </p>
              <p className="mt-0.5 text-xs text-text-tertiary">
                {t('detail.settings.content.expressHint')}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => setExpressOpen(true)}
              data-testid="screen-express-button"
            >
              <Sparkles className="h-4 w-4" aria-hidden />
              {t('detail.settings.content.expressButton')}
            </Button>
          </div>
        </div>
      )}

      {/* Pairing — open only when the screen needs to be (re-)paired */}
      <PairingAccessCard
        screen={screen}
        orgSlug={orgSlug}
        onRegenerate={onRegenerate}
        onUnlocked={onUnlocked}
      />

      {hasIssues && (
        <CollapsibleSection
          title={t('detail.overview.sections.recentIssues')}
          icon={AlertTriangle}
          defaultOpen
          testId="overview-section-recent-issues"
        >
          <RecentIssuesPanel
            status={screen.status}
            diagnostics={diagnostics}
            loading={diagnosticsLoading}
            error={diagnosticsError}
          />
        </CollapsibleSection>
      )}

      <CollapsibleSection
        title={t('detail.overview.sections.deviceInfo')}
        icon={Monitor}
        defaultOpen={false}
        testId="overview-section-device-info"
      >
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
          <InfoRow label={t('detail.overview.deviceInfo.model')} value={deviceModel} />
          <InfoRow label={t('detail.overview.deviceInfo.osVersion')} value={osVersion} />
          <InfoRow label={t('detail.overview.deviceInfo.appVersion')} value={appVersion} />
          <InfoRow label={t('detail.overview.deviceInfo.userAgent')} value={screen.userAgent} mono truncate />
          <InfoRow label={t('detail.overview.deviceInfo.lastIp')} value={screen.lastIp} mono />
        </dl>
      </CollapsibleSection>

      <CollapsibleSection
        title={t('detail.overview.sections.display')}
        icon={Sliders}
        defaultOpen={false}
        testId="overview-section-display"
      >
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
          <InfoRow
            label={t('detail.overview.display.aspectRatio')}
            value={t('detail.overview.display.aspectValue', {
              aspect: aspectLabel(screen.resolutionW, screen.resolutionH),
              orientation: t(`detail.orientation.${orientationKey}`),
            })}
          />
          <InfoRow
            label={t('detail.overview.display.resolution')}
            value={t('detail.overview.display.resolutionValue', {
              w: screen.resolutionW,
              h: screen.resolutionH,
            })}
          />
          <InfoRow
            label={t('detail.overview.display.created')}
            value={dateFmt.format(new Date(screen.createdAt))}
          />
        </dl>
      </CollapsibleSection>

      <ExpressPutOnScreenDialog
        screen={screen}
        open={expressOpen}
        onOpenChange={setExpressOpen}
        onAssigned={onPlaylistCreated}
      />
    </div>
  );
}

// =============================================================================
// Now Playing card — permanent, polling, owns the playlist binding
// =============================================================================

/**
 * Client-side staleness re-gate for the player-reported playhead: 2 × the
 * player's 30s heartbeat (`HEARTBEAT_INTERVAL_MS`,
 * apps/player/src/utils/constants.ts) + slack — mirrors the API's own gate.
 * The server already nulls a stale playhead, but a wedged poll, a dropped
 * socket, or a tab resumed from the background could otherwise keep
 * extrapolating a frozen sample forever.
 *
 * Clock discipline (FX3b): the gate compares `Date.now()` against the
 * BROWSER-clock receipt time of the last successful update — never against
 * the payload's server-stamped `reportedAt`/`at`. Cross-clock math would let
 * a skewed dashboard clock permanently hide (or distort) the progress UI;
 * both the poll and the live socket patch already advance their position to
 * response/event time on the SERVER's clock, so receipt-time extrapolation
 * is all that's left to do here.
 *
 * PERFORMANCE_PLAN 4.1 (web) — this same constant also gates the card-wide
 * staleness chip: >65s since the last update from EITHER channel (poll or
 * live socket patch) reads as "this may be out of date" rather than letting
 * a slower fallback interval look like a silent freeze.
 */
const PLAYHEAD_STALE_AFTER_MS = 65_000;

/**
 * Fallback poll cadence (PERFORMANCE_PLAN 4.1 web). The primary update path
 * is the `/dashboard` socket's `screen:now-playing` event (fired on every
 * ~30s player heartbeat, live-patched via `useLiveNowPlayingPatch`); this
 * interval only re-hits the resolver when the socket has been quiet — e.g.
 * a dropped connection, or to pick up composition/playlist-name changes
 * after an item change (see the `refetchNonce` effect dependency below).
 */
const NOW_PLAYING_POLL_MS = 30_000;

function NowPlayingCard({
  screen,
  playlists,
  onExpressOpen,
}: {
  screen: Screen;
  playlists: readonly Playlist[];
  /** Opens the express "put a single design on this screen" dialog — the
   *  demoted quick-start entry point once content is already assigned. */
  onExpressOpen: () => void;
}): JSX.Element {
  const t = useTranslations('screens');
  const tHelp = useTranslations('help');
  const getErrorMessage = useErrorMessage();
  const router = useRouter();
  const formatRelativeTime = useFormatRelativeTime();
  const [nowPlayingState, setNowPlayingState] = useState<{
    data: ScreenNowPlaying | null;
    /** Browser-clock (`Date.now()`) receipt time of `data` — the ONLY clock
     *  the playhead freshness gate and extrapolation may use (mirrors
     *  TanStack Query's `dataUpdatedAt`). 0 = nothing received yet. */
    dataUpdatedAt: number;
  }>({ data: null, dataUpdatedAt: 0 });
  const nowPlaying = nowPlayingState.data;
  const nowPlayingUpdatedAt = nowPlayingState.dataUpdatedAt;
  const [saving, setSaving] = useState(false);

  // Live-viewing registration (PERFORMANCE_PLAN 4.1 web) — tells
  // `useScreensSocket`'s `screen:now-playing` handler this screen is
  // actually being looked at, so a heartbeat for a screen nobody has open
  // never does any work here. Cleared on unmount (route away / screen swap).
  useEffect(() => {
    useNowPlayingLiveStore.getState().setActiveScreen(screen.id);
    return () => {
      useNowPlayingLiveStore.getState().clearActiveScreen(screen.id);
    };
  }, [screen.id]);

  const livePatch = useLiveNowPlayingPatch(screen.id);
  const refetchNonce = useNowPlayingRefetchNonce(screen.id);

  // Immediate-save playlist binding (no submit button) — the store upsert
  // gives instant headline feedback via `screen.currentPlaylistName`; the
  // now-playing socket/poll confirms once the resolver catches up.
  const handleAssign = async (next: string): Promise<void> => {
    setSaving(true);
    try {
      const res = (await assignPlaylistToScreen(screen.id, next || null)) as unknown as
        | { data?: Screen }
        | Screen;
      const updated = (res as { data?: Screen }).data ?? (res as Screen);
      useScreensStore.getState().upsertScreen(updated);
      notify.success(t('detail.toast.contentSaved'));
    } catch (err: unknown) {
      notify.error(t('detail.toast.saveFailed', { reason: getErrorMessage(err) }));
    } finally {
      setSaving(false);
    }
  };

  // Poll the resolver as a 30s FALLBACK (PERFORMANCE_PLAN 4.1 web) — the
  // primary update path is the `screen:now-playing` socket event, live via
  // `livePatch` below. Paused entirely while the tab is hidden (a
  // backgrounded dashboard tab has no reason to keep hitting the resolver),
  // resuming with an immediate refetch on visibilitychange. Also re-runs
  // immediately whenever the socket signals an item change (`refetchNonce`)
  // so the composition/playlist name catches up with what the live playhead
  // is already showing. A single in-flight guard + the cancelled flag keep a
  // slow response from overwriting newer state on unmount.
  useEffect(() => {
    let cancelled = false;
    let intervalHandle: number | undefined;

    const fetchNow = async (): Promise<void> => {
      try {
        const data = await getNowPlaying(screen.id);
        // Stamp the receipt on the browser clock — this is what the
        // playhead freshness gate + extrapolation run against.
        if (!cancelled) setNowPlayingState({ data, dataUpdatedAt: Date.now() });
      } catch {
        // Transient resolver/network errors must not break the card — the
        // next tick retries. The static screen fields below still render.
        if (!cancelled) setNowPlayingState({ data: null, dataUpdatedAt: 0 });
      }
    };

    const stopInterval = (): void => {
      if (intervalHandle !== undefined) {
        window.clearInterval(intervalHandle);
        intervalHandle = undefined;
      }
    };
    const startInterval = (): void => {
      stopInterval();
      intervalHandle = window.setInterval(() => void fetchNow(), NOW_PLAYING_POLL_MS);
    };
    const onVisibilityChange = (): void => {
      if (document.hidden) {
        stopInterval();
      } else {
        void fetchNow();
        startInterval();
      }
    };

    if (!document.hidden) {
      void fetchNow();
      startInterval();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      stopInterval();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [screen.id, refetchNonce]);

  const source = nowPlaying?.source ?? null;
  const isEmergency = source === 'emergency-override';
  const isSchedule = source === 'schedule' && Boolean(nowPlaying?.activeScheduleId);
  const total = nowPlaying?.totalItems ?? 0;
  const idx = nowPlaying?.currentItemIndex ?? null;
  const compositionName = nowPlaying?.currentCompositionName ?? null;

  // Player-reported playhead: TWO sources — the 30s poll's
  // `nowPlaying.playhead` and the live `screen:now-playing` socket patch —
  // unified into ONE current sample by picking whichever landed most
  // recently (receipt clock). This is the single source of truth the
  // freshness gate and extrapolation below read from, so the two update
  // paths can never fight or double-advance the bar.
  const pollSample = nowPlaying?.playhead
    ? {
        positionSec: nowPlaying.playhead.positionSec,
        durationSec: nowPlaying.playhead.durationSec,
        receivedAt: nowPlayingUpdatedAt,
      }
    : null;
  const wsSample = livePatch
    ? {
        positionSec: livePatch.positionSeconds,
        durationSec: livePatch.durationSeconds,
        receivedAt: livePatch.receivedAt,
      }
    : null;
  const currentSample =
    wsSample && (!pollSample || wsSample.receivedAt >= pollSample.receivedAt)
      ? wsSample
      : pollSample;

  // Re-gated client-side against the CHOSEN sample's own receipt timestamp
  // (browser clock vs browser clock; never a server-stamped `reportedAt`/
  // `at`) so a frozen sample never keeps ticking after a wedged poll, a
  // dropped socket, or a backgrounded tab.
  const playheadFresh =
    currentSample !== null &&
    currentSample.receivedAt > 0 &&
    Date.now() - currentSample.receivedAt <= PLAYHEAD_STALE_AFTER_MS;
  const livePlayhead = playheadFresh ? currentSample : null;

  // Card-wide staleness (PERFORMANCE_PLAN 4.1 web): >65s since the last
  // update from EITHER channel, independent of whether a playhead exists at
  // all (a static design / `source: 'none'` still needs its own staleness
  // signal). Reuses PLAYHEAD_STALE_AFTER_MS so "the bar disappears" and "the
  // chip appears" always agree.
  const lastUpdatedAt = Math.max(nowPlayingUpdatedAt, livePatch?.receivedAt ?? 0);
  const isStale = lastUpdatedAt > 0 && Date.now() - lastUpdatedAt > PLAYHEAD_STALE_AFTER_MS;

  // 1s re-render tick, armed for the lifetime of the mounted card (not just
  // while a playhead is fresh, unlike the prior single-source version) —
  // BOTH the playhead extrapolation below AND the staleness chip above need
  // to stay reactive even on a source with no playhead at all.
  const [renderTick, setRenderTick] = useState(0);
  useEffect(() => {
    const handle = window.setInterval(() => setRenderTick(Date.now()), 1000);
    return () => window.clearInterval(handle);
  }, []);

  // Seconds into the current item: the chosen sample already advanced its
  // position to response/event time on the SERVER's clock; here we only add
  // the browser-side time since that sample was RECEIVED (receipt timestamp
  // vs Date.now() — same clock), clamped at the item's duration so the bar
  // parks full until the next update advances the item (never overshoots
  // into the next one).
  const positionSec = livePlayhead
    ? Math.min(
        livePlayhead.positionSec +
          Math.max(0, (renderTick || Date.now()) - livePlayhead.receivedAt) / 1000,
        livePlayhead.durationSec ?? Number.POSITIVE_INFINITY,
      )
    : null;

  const playlistId = nowPlaying?.playlistId ?? screen.currentPlaylistId;
  // Trust the store screen's denormalized name first so an assign reflects
  // instantly (upsert / `screen:content` socket patch); the now-playing
  // socket/poll only confirms it once the resolver catches up.
  const playlistName =
    screen.currentPlaylistName ?? nowPlaying?.playlistName ?? null;

  // Headline: composition name → playlist name → "nothing playing".
  const headline = compositionName
    ?? playlistName
    ?? (total > 0 || screen.currentPlaylistId
      ? t('detail.overview.hero.playlistLabel')
      : t('detail.nowPlaying.nothingPlaying'));

  return (
    <div
      data-testid="now-playing-card"
      data-source={source ?? 'unknown'}
      className="rounded-lg border border-border bg-[color:var(--surface-1)] p-4 sm:p-5"
    >
      {isEmergency && (
        <div
          data-testid="now-playing-emergency"
          className="mb-4 flex items-center gap-2 rounded-md border border-[color:var(--error-500)]/40 bg-[color:color-mix(in_oklch,var(--danger)_12%,transparent)] px-3 py-2 text-sm font-medium text-[color:var(--tone-error-fg)]"
        >
          <Siren className="h-4 w-4 shrink-0" aria-hidden />
          {t('detail.nowPlaying.emergencyActive')}
        </div>
      )}
      {isSchedule && (
        <div
          data-testid="now-playing-schedule"
          className="mb-4 flex items-center gap-2 rounded-md border border-border bg-[color:var(--surface-2)]/50 px-3 py-2 text-sm text-text-secondary"
        >
          <CalendarClock className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden />
          {t('detail.nowPlaying.scheduleOverriding', {
            name: nowPlaying?.activeScheduleName ?? '—',
          })}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-[18rem_1fr]">
        <ScreenLiveSnapshot screen={screen} className="w-full" />
        <div className="min-w-0 space-y-3">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
              {t('detail.nowPlaying.title')}
            </p>
            <p
              className="mt-1 truncate text-base font-semibold text-text-primary"
              data-testid="now-playing-headline"
              title={headline}
            >
              {headline}
            </p>
            {total > 0 && (
              <>
                <p className="mt-1 text-sm text-text-secondary" data-testid="now-playing-page">
                  {idx !== null
                    ? t('detail.nowPlaying.pageLabel', { current: idx + 1, total })
                    : t('detail.nowPlaying.pageCount', { total })}
                  {livePlayhead !== null && positionSec !== null && (
                    <span className="text-text-tertiary">
                      {' · '}
                      {formatDuration(positionSec)}
                      {livePlayhead.durationSec !== null && livePlayhead.durationSec > 0
                        ? ` / ${formatDuration(livePlayhead.durationSec)}`
                        : ''}
                    </span>
                  )}
                </p>
                {livePlayhead !== null &&
                  livePlayhead.durationSec !== null &&
                  livePlayhead.durationSec > 0 &&
                  positionSec !== null && (
                    <div
                      role="progressbar"
                      aria-label={t('detail.nowPlaying.progressLabel')}
                      aria-valuemin={0}
                      aria-valuemax={livePlayhead.durationSec}
                      aria-valuenow={Math.round(positionSec)}
                      data-testid="now-playing-progress"
                      className="mt-1.5 h-1 w-full max-w-xs overflow-hidden rounded-full bg-[color:var(--surface-2)]"
                    >
                      {/* Accent as BACKGROUND only (Rule 13 — never accent as
                          foreground text). */}
                      <div
                        className="h-full rounded-full bg-[color:var(--accent)]"
                        style={{
                          width: `${Math.min(100, (positionSec / livePlayhead.durationSec) * 100)}%`,
                        }}
                      />
                    </div>
                  )}
              </>
            )}
            {total === 0 && !isEmergency && (
              <p className="mt-1 text-xs text-text-tertiary">
                {t('detail.overview.hero.noneHint')}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-text-secondary">
            <StatusBadge status={screen.status} disabled={!screen.enabled} />
            <span className="inline-flex items-center gap-1">
              <span className="text-text-tertiary">
                {t('detail.overview.hero.lastSeenLabel')}:
              </span>
              {formatRelativeTime(screen.lastSeenAt)}
            </span>
            {/* Staleness chip (PERFORMANCE_PLAN 4.1 web) — surfaces the
                slower fallback cadence as intentional rather than a silent
                freeze once neither the socket nor the poll has updated this
                card in PLAYHEAD_STALE_AFTER_MS. */}
            {isStale && (
              <Badge
                tone="warning"
                size="xs"
                dot
                data-testid="now-playing-stale-chip"
                title={t('detail.nowPlaying.staleHint')}
              >
                {t('detail.nowPlaying.staleChip')}
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-4">
            {playlistId && (
              <Link
                href={`/playlists/${playlistId}`}
                className="inline-flex items-center gap-1 text-sm font-medium text-[color:var(--brand-400)] hover:underline max-lg:min-h-11"
                data-testid="now-playing-open-playlist"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                {t('detail.nowPlaying.openPlaylist')}
              </Link>
            )}
            {nowPlaying?.currentCompositionId && (
              <Link
                href={`/compositions/${nowPlaying.currentCompositionId}`}
                className="inline-flex items-center gap-1 text-sm font-medium text-[color:var(--brand-400)] hover:underline max-lg:min-h-11"
                data-testid="now-playing-view-composition"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                {t('detail.nowPlaying.viewComposition')}
              </Link>
            )}
          </div>

          {/* Playlist binding — the one place an operator puts content on a
              screen. Saves immediately on change (no submit button). */}
          <FormField
            label={t('detail.settings.content.assignPlaylistLabel')}
            hint={t('detail.settings.content.assignPlaylistHint')}
          >
            {(p) =>
              playlists.length === 0 ? (
                <p className="text-sm text-text-tertiary" data-testid="screen-no-playlists">
                  {t('detail.settings.content.noPlaylists')}
                </p>
              ) : (
                <Select
                  {...p}
                  className="w-full"
                  value={screen.currentPlaylistId ?? ''}
                  disabled={saving}
                  onChange={(e) => void handleAssign(e.target.value)}
                  data-testid="screen-playlist-select"
                >
                  <option value="">{t('detail.settings.field.playlist.optionNone')}</option>
                  {playlists.map((p2) => (
                    <option key={p2.id} value={p2.id}>
                      {p2.name}
                    </option>
                  ))}
                </Select>
              )
            }
          </FormField>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => router.push('/playlists')}
              data-testid="screen-new-playlist-shortcut"
            >
              <Plus className="h-4 w-4" aria-hidden />
              {t('detail.settings.content.newPlaylistShortcut')}
            </Button>
            {/* Demoted express path: once content is assigned, the quick-start
                card collapses into this compact secondary action. */}
            {Boolean(screen.currentPlaylistId) && (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={onExpressOpen}
                  data-testid="screen-express-compact"
                >
                  <Sparkles className="h-4 w-4" aria-hidden />
                  {t('detail.settings.content.expressCompact')}
                </Button>
                <HelpHint
                  testId="screen-content-help"
                  label={tHelp('hints.screenContent.label')}
                  title={tHelp('hints.screenContent.title')}
                  text={tHelp('hints.screenContent.body')}
                  learnMoreHref="/help#screens"
                  learnMoreLabel={tHelp('learnMore')}
                />
              </>
            )}
          </div>

          {/* Screen-capture (SA-16 / ST-11): record what this screen is
              showing right now over a chosen window — a server-side headless
              capture that lands in the recordings library. */}
          <div className="pt-1">
            <RecordScreenButton screen={screen} />
          </div>
        </div>
      </div>
    </div>
  );
}

function InfoRow({
  label,
  value,
  mono,
  truncate,
}: {
  label: string;
  value: string | null | undefined;
  mono?: boolean;
  truncate?: boolean;
}): JSX.Element {
  return (
    <>
      <dt className="text-text-tertiary">{label}</dt>
      <dd
        className={cn(
          'min-w-0 text-text-primary',
          mono && 'font-mono text-xs',
          truncate && 'truncate',
        )}
        title={truncate && value ? value : undefined}
      >
        {value ?? <span className="text-text-tertiary">—</span>}
      </dd>
    </>
  );
}
