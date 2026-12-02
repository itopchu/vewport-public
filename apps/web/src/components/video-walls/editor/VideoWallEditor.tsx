'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Loader2 } from 'lucide-react';
import type { Playlist, VideoWallTile } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { getVideoWall, updateVideoWall } from '@/lib/video-walls-api';
import { listPlaylists } from '@/lib/playlists-api';
import { formatErrorMessage } from '@/lib/utils';
import { EditorDeviceGate } from '@/components/shared/editor/EditorDeviceGate';
import { useVideoWallEditorStore } from '@/stores/videoWallEditorStore';
import { VideoWallCanvas } from './VideoWallCanvas';
import { VideoWallLayersPanel } from './VideoWallLayersPanel';
import { VideoWallPropertiesPanel } from './VideoWallPropertiesPanel';
import { VideoWallToolbar } from './VideoWallToolbar';
import { VideoWallShortcutsOverlay } from './VideoWallShortcutsOverlay';
import {
  tenantVideoWallTileSource,
  type VideoWallDataAdapter,
  type VideoWallTileSource,
} from './video-wall-data-adapter';

interface VideoWallEditorProps {
  /** VideoWall id from the `/video-walls/[id]/edit` route segment. */
  id: string;
  /**
   * OPTIONAL data seam (additive). When omitted, the editor loads/saves via
   * the tenant `video-walls-api` / `video-wall-tiles-api` / `playlists-api`
   * functions. When provided (admin console), the load (wall + tiles + the
   * org's playlists), the wholesale save, and the per-tile lifecycle route
   * through the adapter (admin token, no X-Org-Id). Only device pairing —
   * a tenant-only action with no admin route — is suppressed in admin mode.
   */
  adapter?: VideoWallDataAdapter;
}

/** Inset (px) between the canvas artboard and its scroll viewport. */
const VIEWPORT_PADDING = 64;

/**
 * Top-level layout editor. Loads the layout plus its tiles and the org's
 * playlists, hosts the drag-and-drop canvas + inspector, and persists
 * the working copy back via `PATCH /v1/video-walls` (dirty tiles save
 * first as individual tile PATCHes).
 *
 * Keyboard: ⌫/Delete removes the selection, Esc clears it, arrow keys
 * nudge it (Shift = ×10), ⌘/Ctrl+S saves. A dirty working copy guards
 * the browser's unload.
 */
export function VideoWallEditor({
  id,
  adapter,
}: VideoWallEditorProps): JSX.Element {
  // Dense pointer-driven editor — desktop-gated like the designer
  // (docs/MOBILE.md). The gate renders first, so no data loads on a
  // narrow client.
  return (
    <EditorDeviceGate testId="videowall-device-gate">
      <VideoWallEditorInner id={id} adapter={adapter} />
    </EditorDeviceGate>
  );
}

function VideoWallEditorInner({
  id,
  adapter,
}: VideoWallEditorProps): JSX.Element {
  const t = useTranslations('videoWalls.editor');

  // The adapter's presence IS admin mode: every load/save routes through the
  // admin endpoints and the tenant-only pairing affordance is suppressed.
  const adminMode = adapter !== undefined;

  // Tile lifecycle source: tenant client by default, the adapter's
  // admin-scoped implementation in the admin console.
  const tileSource = useMemo<VideoWallTileSource>(
    () => adapter?.tiles ?? tenantVideoWallTileSource,
    [adapter],
  );

  const layout = useVideoWallEditorStore((s) => s.layout);
  const setVideoWall = useVideoWallEditorStore((s) => s.setVideoWall);
  const setTiles = useVideoWallEditorStore((s) => s.setTiles);
  const markTilesSaved = useVideoWallEditorStore((s) => s.markTilesSaved);
  const markSaved = useVideoWallEditorStore((s) => s.markSaved);
  const reset = useVideoWallEditorStore((s) => s.reset);
  const setZoom = useVideoWallEditorStore((s) => s.setZoom);
  const leftPanelCollapsed = useVideoWallEditorStore(
    (s) => s.leftPanelCollapsed,
  );
  const rightPanelCollapsed = useVideoWallEditorStore(
    (s) => s.rightPanelCollapsed,
  );

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);

  const viewportRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      // Admin console routes every referenced-content load through the adapter
      // (admin token, no X-Org-Id) so an admin editor never 404s on a cross-org
      // tenant fetch; the tenant editor uses the org-scoped api functions. The
      // wall's tiles load alongside the wall itself.
      const [loaded, playlistList, tileRows] = await Promise.all([
        adapter ? adapter.loadVideoWall(id) : getVideoWall(id),
        adapter
          ? adapter.listPlaylists()
          : listPlaylists({ pageSize: 100 }).then((page) => page.data),
        tileSource.listTiles(id),
      ]);
      setPlaylists(playlistList);
      setVideoWall(loaded);
      setTiles(tileRows);
    } catch (err: unknown) {
      setError(formatErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [id, adapter, tileSource, setVideoWall, setTiles]);

  useEffect(() => {
    void load();
  }, [load]);

  // Drop editor state when leaving the page.
  useEffect(() => reset, [reset]);

  /**
   * Scale the playground so the bounding box of everything currently on
   * it fits the viewport. An empty layout falls back to a 1920×1080
   * reference frame so the operator has somewhere to drop the first
   * item; the resulting zoom is clamped to a sane editing range.
   */
  const fitToView = useCallback((): void => {
    const el = viewportRef.current;
    const state = useVideoWallEditorStore.getState();
    const current = state.layout;
    if (!el || !current) return;
    const availW = el.clientWidth - VIEWPORT_PADDING;
    const availH = el.clientHeight - VIEWPORT_PADDING;
    if (availW <= 0 || availH <= 0) return;

    const rects = [
      ...Object.values(state.tiles).map((tile) => tile.viewport),
      ...current.zones.map((z) => z.rect),
      ...current.elements.map((e) => e.rect),
    ];
    let contentW: number;
    let contentH: number;
    if (rects.length === 0) {
      contentW = 1920;
      contentH = 1080;
    } else {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const r of rects) {
        if (r.x < minX) minX = r.x;
        if (r.y < minY) minY = r.y;
        if (r.x + r.w > maxX) maxX = r.x + r.w;
        if (r.y + r.h > maxY) maxY = r.y + r.h;
      }
      contentW = Math.max(1, maxX - minX);
      contentH = Math.max(1, maxY - minY);
    }
    setZoom(Math.min(availW / contentW, availH / contentH));
  }, [setZoom]);

  // Fit once the canvas viewport has mounted.
  useEffect(() => {
    if (!loading && !error && layout) fitToView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error, layout?.id]);

  const handleSave = useCallback(async (): Promise<void> => {
    const state = useVideoWallEditorStore.getState();
    const current = state.layout;
    if (!current) return;
    setSaving(true);
    // The wholesale payload is identical in both modes; admin mode routes it
    // through the adapter (admin token, no X-Org-Id), the tenant editor uses
    // updateVideoWall. Tiles are SERVER ROWS — never part of this payload.
    const payload = {
      name: current.name,
      virtualW: current.virtualW,
      virtualH: current.virtualH,
      zones: current.zones,
      elements: current.elements,
    };
    try {
      // Persist every dirty tile as its own PATCH first, so a tile failure
      // aborts the save while the working copy (and its dirty flags) stays
      // intact for a retry.
      if (state.dirtyTileIds.size > 0) {
        const dirtyRows = [...state.dirtyTileIds]
          .map((tileId) => state.tiles[tileId])
          .filter((row): row is VideoWallTile => row !== undefined);
        const saved = await Promise.all(
          dirtyRows.map((tile) =>
            tileSource.updateTile(current.id, tile.id, {
              name: tile.name,
              aspectW: tile.aspectW,
              aspectH: tile.aspectH,
              viewport: tile.viewport,
              physical: tile.physical,
              positionIndex: tile.positionIndex,
              enabled: tile.enabled,
            }),
          ),
        );
        markTilesSaved(saved);
      }
      const saved = adapter
        ? await adapter.saveVideoWall(current.id, payload)
        : await updateVideoWall(current.id, payload);
      markSaved(saved);
      notify.success(t('toast.saved'));
    } catch (err: unknown) {
      notify.error(t('toast.saveFailed', { error: formatErrorMessage(err) }));
    } finally {
      setSaving(false);
    }
  }, [adapter, tileSource, markTilesSaved, markSaved, t]);

  // Keyboard shortcuts.
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSave();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      const store = useVideoWallEditorStore.getState();
      const sel = store.selection;
      if (e.key === 'Escape') {
        store.clearSelection();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
        e.preventDefault();
        // A tile is a SERVER ROW — removal goes through the tile
        // inspector's confirmed Remove-tile (DELETE + store removal), never
        // the bare Delete key, so the working copy can't desync silently.
        if (sel.kind !== 'tile') store.removeSelected();
        return;
      }
      if (sel && e.key.startsWith('Arrow') && store.layout) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const current = store.layout;
        const rect =
          sel.kind === 'zone'
            ? current.zones.find((z) => z.id === sel.id)?.rect
            : sel.kind === 'element'
              ? current.elements.find((el) => el.id === sel.id)?.rect
              : store.tiles[sel.id]?.viewport;
        if (!rect) return;
        let x = rect.x;
        let y = rect.y;
        if (e.key === 'ArrowLeft') x -= step;
        if (e.key === 'ArrowRight') x += step;
        if (e.key === 'ArrowUp') y -= step;
        if (e.key === 'ArrowDown') y += step;
        // No clamping: the playground is unbounded.
        store.setRect(sel.kind, sel.id, { ...rect, x, y });
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleSave]);

  // Warn before discarding unsaved work.
  useEffect(() => {
    function onBeforeUnload(e: BeforeUnloadEvent): void {
      if (useVideoWallEditorStore.getState().dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const playlistNames = useMemo(
    () => Object.fromEntries(playlists.map((p) => [p.id, p.name])),
    [playlists],
  );

  if (loading) {
    return (
      <div
        className="flex min-h-[20rem] items-center justify-center text-sm text-text-tertiary"
        data-testid="layout-editor-loading"
      >
        <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
        {t('loading')}
      </div>
    );
  }

  if (error || !layout) {
    return (
      <div
        className="flex min-h-[20rem] flex-col items-center justify-center gap-3 text-sm"
        data-testid="layout-editor-error"
      >
        <p className="text-status-error">{error ?? t('notFound')}</p>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          {t('retry')}
        </Button>
      </div>
    );
  }

  return (
    <div
      className="flex h-[calc(100dvh-7rem)] min-h-[34rem] flex-col overflow-hidden rounded-xl border border-border"
      data-testid="layout-editor"
    >
      <VideoWallToolbar
        saving={saving}
        onSave={handleSave}
        onFit={fitToView}
        tileSource={tileSource}
      />
      <div className="flex min-h-0 flex-1">
        {leftPanelCollapsed ? null : <VideoWallLayersPanel />}
        <div ref={viewportRef} className="relative min-w-0 flex-1">
          <VideoWallCanvas playlistNames={playlistNames} />
        </div>
        {rightPanelCollapsed ? null : (
          <VideoWallPropertiesPanel
            playlists={playlists}
            adminMode={adminMode}
            tileSource={tileSource}
          />
        )}
      </div>
      <VideoWallShortcutsOverlay />
    </div>
  );
}
