'use client';

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Socket } from 'socket.io-client';
import {
  EDITOR_ENTITY_UPDATED_EVENT,
  TILE_STATUS_EVENT,
  type EditorEntityKind,
  type EditorEntityUpdate,
  type ScreenStatus,
  type TileStatusEvent,
  type VideoWallTile,
  type VideoWallTileStatus,
} from '@vewport/shared-types';
import { acquireDashboardSocket } from '@/lib/dashboard-socket';
import { mediaKeys } from '@/hooks/useMedia';
import { videoWallsKeys } from '@/hooks/useVideoWalls';
import { alertsKeys } from '@/hooks/useAlerts';
import { useAuthStore } from '@/stores/authStore';
import { useScreensStore } from '@/stores/screensStore';
import { useLivePreviewPresenceStore } from '@/stores/livePreviewPresenceStore';
import { useEditorPresenceStore } from '@/stores/editorPresenceStore';
import { useVideoWallEditorStore } from '@/stores/videoWallEditorStore';
import { useNowPlayingLiveStore } from '@/stores/nowPlayingLiveStore';

interface ScreenStatusEvent {
  screenId: string;
  status: ScreenStatus;
  lastSeenAt: string | null;
}

/**
 * Server-emitted on the `/dashboard` namespace (org room) whenever a
 * screen's bound playlist changes — an assign/clear from any tab or the
 * screen-detail Settings form. Carries the resolved playlist name so the
 * list label updates without a second fetch.
 */
interface ScreenContentEvent {
  screenId: string;
  currentPlaylistId: string | null;
  currentPlaylistName: string | null;
}

/**
 * Session 7.2 Track C — server-emitted preview presence update.
 * `status === 'live'` REQUIRES the `designer` field; `'idle'` ignores it.
 */
interface PreviewStatusChangedEvent {
  screenId: string;
  status: 'live' | 'idle';
  designer?: { userId: string; name: string };
}

/**
 * PERFORMANCE_PLAN 4.1 (web) — server-emitted on every player heartbeat
 * (~30s per screen). Carries the player-reported playback position; the
 * screen-detail Overview page patches its Now Playing card live from this
 * instead of relying solely on its 30s HTTP fallback poll. `playhead` is
 * null for a non-playlist / unbound source, matching the REST resolver's own
 * convention. `itemChanged` tells the client the resolved item id no longer
 * matches the previous heartbeat — the client should refetch the full
 * now-playing payload (composition/playlist name, total items, …) rather
 * than trust the stale poll data alongside a new playhead.
 */
interface ScreenNowPlayingEvent {
  screenId: string;
  playhead: {
    itemId: string;
    positionSeconds: number;
    durationSeconds: number | null;
  } | null;
  itemChanged: boolean;
  at: string;
}

/**
 * P2 Emergency Alert follow-up (PERFORMANCE_PLAN 4.1) — server-emitted
 * whenever an alert is broadcast, cleared, or auto-restored for the org.
 * Carries only the org id; the client re-fetches the active-alerts list
 * rather than trust a payload-carried alert shape.
 */
interface AlertsChangedEvent {
  orgId: string;
}

const LOG_PREFIX = '[dashboard-ws]';

function isScreenStatusEvent(value: unknown): value is ScreenStatusEvent {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.screenId !== 'string') return false;
  if (typeof record.status !== 'string') return false;
  if (record.lastSeenAt !== null && typeof record.lastSeenAt !== 'string') return false;
  return true;
}

/** The three tile lifecycle states the server can broadcast. */
const TILE_STATUSES: ReadonlySet<VideoWallTileStatus> = new Set([
  'pairing',
  'online',
  'offline',
]);

function isTileStatusEvent(value: unknown): value is TileStatusEvent {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.tileId !== 'string') return false;
  if (typeof record.videoWallId !== 'string') return false;
  if (
    typeof record.status !== 'string' ||
    !TILE_STATUSES.has(record.status as VideoWallTileStatus)
  ) {
    return false;
  }
  if (record.lastSeenAt !== null && typeof record.lastSeenAt !== 'string') return false;
  return true;
}

function isScreenContentEvent(value: unknown): value is ScreenContentEvent {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.screenId !== 'string') return false;
  if (record.currentPlaylistId !== null && typeof record.currentPlaylistId !== 'string') {
    return false;
  }
  if (record.currentPlaylistName !== null && typeof record.currentPlaylistName !== 'string') {
    return false;
  }
  return true;
}

const EDITOR_ENTITY_KINDS: ReadonlySet<EditorEntityKind> = new Set([
  'design',
  'composition',
  'media',
]);

function isEditorEntityUpdate(value: unknown): value is EditorEntityUpdate {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  if (typeof r['kind'] !== 'string') return false;
  if (!EDITOR_ENTITY_KINDS.has(r['kind'] as EditorEntityKind)) return false;
  if (typeof r['id'] !== 'string') return false;
  if (typeof r['at'] !== 'string') return false;
  if (r['actor'] !== null) {
    if (!r['actor'] || typeof r['actor'] !== 'object') return false;
    const a = r['actor'] as Record<string, unknown>;
    if (typeof a['userId'] !== 'string') return false;
    if (typeof a['name'] !== 'string') return false;
  }
  return true;
}

function isPreviewStatusChangedEvent(
  value: unknown,
): value is PreviewStatusChangedEvent {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  if (typeof r['screenId'] !== 'string') return false;
  if (r['status'] !== 'live' && r['status'] !== 'idle') return false;
  if (r['designer'] !== undefined) {
    if (!r['designer'] || typeof r['designer'] !== 'object') return false;
    const d = r['designer'] as Record<string, unknown>;
    if (typeof d['userId'] !== 'string') return false;
    if (typeof d['name'] !== 'string') return false;
  }
  return true;
}

function isScreenNowPlayingEvent(value: unknown): value is ScreenNowPlayingEvent {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  if (typeof r['screenId'] !== 'string') return false;
  if (typeof r['itemChanged'] !== 'boolean') return false;
  if (typeof r['at'] !== 'string') return false;
  if (r['playhead'] !== null) {
    if (!r['playhead'] || typeof r['playhead'] !== 'object') return false;
    const p = r['playhead'] as Record<string, unknown>;
    if (typeof p['itemId'] !== 'string') return false;
    if (typeof p['positionSeconds'] !== 'number') return false;
    if (p['durationSeconds'] !== null && typeof p['durationSeconds'] !== 'number') {
      return false;
    }
  }
  return true;
}

function isAlertsChangedEvent(value: unknown): value is AlertsChangedEvent {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return typeof r['orgId'] === 'string';
}

/**
 * Side-effect hook: ensures a Socket.IO connection to the `/dashboard`
 * namespace exists once the user is authenticated and has an active org, and
 * pipes `screen:status` events into the screens store.
 *
 * Reconnects automatically when the access token or active org id changes.
 * Returns nothing — mount it once high in the authenticated layout tree.
 *
 * Internally backed by the `dashboard-socket` singleton so other features
 * (e.g. live-preview WebRTC signaling) can reuse the same multiplexed
 * connection without re-authenticating.
 */
export function useScreensSocket(): void {
  const accessToken = useAuthStore((state) => state.accessToken);
  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!accessToken || !activeOrgId) {
      return;
    }

    const acquired = acquireDashboardSocket(accessToken, activeOrgId);
    const socket: Socket = acquired.socket;

    const onDisconnect = (reason: Socket.DisconnectReason): void => {
      // eslint-disable-next-line no-console
      console.debug(LOG_PREFIX + ' disconnected', { reason });
    };
    const onScreenStatus = (payload: unknown): void => {
      if (!isScreenStatusEvent(payload)) {
        // eslint-disable-next-line no-console
        console.debug(LOG_PREFIX + ' ignoring malformed screen:status', {
          payload,
        });
        return;
      }
      useScreensStore
        .getState()
        .patchStatus(payload.screenId, payload.status, payload.lastSeenAt);
    };

    // Live tile presence (fork follow-up F2). Two sinks:
    //  1. The wall-editor store's NON-DIRTYING `applyTileStatus` (status is
    //     server truth, not an edit): the tile inspector badge and the
    //     toolbar "awaiting pairing" chip flip live. A no-op unless the wall
    //     editor currently holds that tile's working copy.
    //  2. The wall's tiles query cache (the detail page's tile rows): the
    //     row's `status`/`lastSeenAt` are patched in place — no refetch. A
    //     no-op unless that wall's tiles are cached.
    const onTileStatus = (payload: unknown): void => {
      if (!isTileStatusEvent(payload)) {
        // eslint-disable-next-line no-console
        console.debug(LOG_PREFIX + ' ignoring malformed tile:status', {
          payload,
        });
        return;
      }
      useVideoWallEditorStore
        .getState()
        .applyTileStatus(payload.tileId, payload.status, payload.lastSeenAt);
      queryClient.setQueryData<VideoWallTile[]>(
        videoWallsKeys.tiles(activeOrgId, payload.videoWallId),
        (rows) =>
          rows?.map((row) =>
            row.id === payload.tileId
              ? { ...row, status: payload.status, lastSeenAt: payload.lastSeenAt }
              : row,
          ),
      );
    };

    const onScreenContent = (payload: unknown): void => {
      if (!isScreenContentEvent(payload)) {
        // eslint-disable-next-line no-console
        console.debug(LOG_PREFIX + ' ignoring malformed screen:content', {
          payload,
        });
        return;
      }
      useScreensStore
        .getState()
        .patchPlaylist(
          payload.screenId,
          payload.currentPlaylistId,
          payload.currentPlaylistName,
        );
    };

    const onPreviewStatus = (payload: unknown): void => {
      if (!isPreviewStatusChangedEvent(payload)) {
        // eslint-disable-next-line no-console
        console.debug(LOG_PREFIX + ' ignoring malformed preview:status-changed', {
          payload,
        });
        return;
      }
      const presence = useLivePreviewPresenceStore.getState();
      if (payload.status === 'live' && payload.designer) {
        presence.setScreenPreviewing(payload.screenId, payload.designer);
      } else if (payload.status === 'idle') {
        presence.setScreenIdle(payload.screenId);
      }
    };

    // On socket disconnect, drop the entire presence map — once we
    // reconnect the api will re-emit current state. Keeping a stale
    // map across a reconnect window risks showing a "LIVE" pill for
    // a session that has already ended.
    const onPresenceDisconnect = (): void => {
      useLivePreviewPresenceStore.getState().clearAll();
    };

    // Phase 6c — external-update awareness. Server broadcasts an
    // EditorEntityUpdate org-wide when a Design / Composition is mutated
    // (flag-gated, off by default). Pipe valid payloads into the editor
    // presence store; open editors filter to the (kind, id) they reference
    // via `useEntityBinding`.
    const onEntityUpdated = (payload: unknown): void => {
      if (!isEditorEntityUpdate(payload)) {
        // eslint-disable-next-line no-console
        console.debug(LOG_PREFIX + ' ignoring malformed entity:updated', {
          payload,
        });
        return;
      }
      useEditorPresenceStore.getState().applyUpdate(payload);
    };

    // Media pipeline finished an asset (READY/FAILED). Refetch the media
    // queries so the grid flips without aggressive polling — the residual
    // 15 s poll in useMediaList is only a fallback for a dropped socket.
    const onMediaStatus = (payload: unknown): void => {
      if (
        !payload ||
        typeof payload !== 'object' ||
        typeof (payload as Record<string, unknown>)['mediaId'] !== 'string'
      ) {
        // eslint-disable-next-line no-console
        console.debug(LOG_PREFIX + ' ignoring malformed media:status', { payload });
        return;
      }
      void queryClient.invalidateQueries({ queryKey: mediaKeys.all(activeOrgId) });
    };

    // Live now-playing playhead (PERFORMANCE_PLAN 4.1 web) — patched into
    // the active-screen-only store; a no-op unless the Overview page for
    // THIS screen is actually mounted (see nowPlayingLiveStore.applyNowPlaying).
    const onNowPlaying = (payload: unknown): void => {
      if (!isScreenNowPlayingEvent(payload)) {
        // eslint-disable-next-line no-console
        console.debug(LOG_PREFIX + ' ignoring malformed screen:now-playing', {
          payload,
        });
        return;
      }
      useNowPlayingLiveStore.getState().applyNowPlaying(payload);
    };

    // Alerts invalidation (PERFORMANCE_PLAN 4.1 web) — the active-alerts
    // query now polls only as a 60s fallback; this event refetches it the
    // moment an alert is broadcast/cleared/auto-restored. Double-checks the
    // org id against the current tab's active org even though the socket
    // room is already org-scoped (Rule 6 — defense in depth on an org-scoped
    // cache key).
    const onAlertsChanged = (payload: unknown): void => {
      if (!isAlertsChangedEvent(payload)) {
        // eslint-disable-next-line no-console
        console.debug(LOG_PREFIX + ' ignoring malformed alerts:changed', {
          payload,
        });
        return;
      }
      if (payload.orgId !== activeOrgId) return;
      void queryClient.invalidateQueries({ queryKey: alertsKeys.active(activeOrgId) });
    };

    socket.on('disconnect', onDisconnect);
    socket.on('disconnect', onPresenceDisconnect);
    socket.on('screen:status', onScreenStatus);
    socket.on(TILE_STATUS_EVENT, onTileStatus);
    socket.on('screen:content', onScreenContent);
    socket.on('preview:status-changed', onPreviewStatus);
    socket.on('media:status', onMediaStatus);
    socket.on(EDITOR_ENTITY_UPDATED_EVENT, onEntityUpdated);
    socket.on('screen:now-playing', onNowPlaying);
    socket.on('alerts:changed', onAlertsChanged);

    return () => {
      socket.off('disconnect', onDisconnect);
      socket.off('disconnect', onPresenceDisconnect);
      socket.off('screen:status', onScreenStatus);
      socket.off(TILE_STATUS_EVENT, onTileStatus);
      socket.off('screen:content', onScreenContent);
      socket.off('preview:status-changed', onPreviewStatus);
      socket.off('media:status', onMediaStatus);
      socket.off(EDITOR_ENTITY_UPDATED_EVENT, onEntityUpdated);
      socket.off('screen:now-playing', onNowPlaying);
      socket.off('alerts:changed', onAlertsChanged);
      // Track C — clear presence on unmount as well so a re-mount in
      // the same tab gets a clean slate.
      useLivePreviewPresenceStore.getState().clearAll();
      // Phase 6c — clear external-update presence on unmount too.
      useEditorPresenceStore.getState().clearAll();
      acquired.release();
    };
  }, [accessToken, activeOrgId, queryClient]);
}
