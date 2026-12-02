'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  ArrowLeft,
  Grid3x3,
  HelpCircle,
  Keyboard,
  Loader2,
  Magnet,
  Monitor,
  MonitorSmartphone,
  PanelLeft,
  PanelRight,
  Redo2,
  Save,
  Square,
  Undo2,
} from 'lucide-react';
import { Button } from '@/components/shared/button';
import { EditorStatusBadge } from '@/components/shared/editor/EditorStatusBadge';
import { EditorToolButton } from '@/components/shared/editor/EditorToolButton';
import { EditorToolbarDivider } from '@/components/shared/editor/EditorToolbarDivider';
import { EditorZoomControls } from '@/components/shared/editor/EditorZoomControls';
import { useUndoRedoShortcuts } from '@/hooks/useUndoRedoShortcuts';
import { useVideoWallEditorStore } from '@/stores/videoWallEditorStore';
import { useUIStore } from '@/stores/uiStore';
import { AddTileDialog } from './AddTileDialog';
import { GridSetupDialog } from './GridSetupDialog';
import { VIDEOWALL_SHORTCUTS_TOGGLE_EVENT } from './VideoWallShortcutsOverlay';
import type { VideoWallTileSource } from './video-wall-data-adapter';

interface VideoWallToolbarProps {
  saving: boolean;
  onSave: () => void;
  /** Recompute zoom so the whole canvas fits the viewport. */
  onFit: () => void;
  /**
   * Tile lifecycle source — the tenant tiles client, or the admin-scoped
   * implementation when the editor runs inside the admin console. "Add
   * tile" creates through it, so both surfaces get the same tile model.
   */
  tileSource: VideoWallTileSource;
}

/**
 * The layout editor's top bar: navigation, add-item actions, the shared
 * zoom/snap/panel controls and the save button with a live save-state
 * indicator.
 *
 * "Add tile" opens the name + ratio dialog — the slug, native resolution,
 * auto-tiled viewport and pairing identity are all derived server-side.
 * "Grid" re-tiles the existing tiles onto an even rows × columns layout
 * for a quick symmetric wall. Tiles still awaiting their device surface a
 * passive "awaiting pairing" count; pairing itself is operator-shows-code,
 * launched from the tile inspector.
 */
export function VideoWallToolbar({
  saving,
  onSave,
  onFit,
  tileSource,
}: VideoWallToolbarProps): JSX.Element {
  const t = useTranslations('videoWalls.editor');
  const tPanels = useTranslations('editor.panels');
  const tTiles = useTranslations('videoWalls.editor.tiles');
  const layout = useVideoWallEditorStore((s) => s.layout);
  const tiles = useVideoWallEditorStore((s) => s.tiles);
  const dirty = useVideoWallEditorStore((s) => s.dirty);
  const zoom = useVideoWallEditorStore((s) => s.zoom);
  const setZoom = useVideoWallEditorStore((s) => s.setZoom);
  const snapEnabled = useVideoWallEditorStore((s) => s.snapEnabled);
  const setSnapEnabled = useVideoWallEditorStore((s) => s.setSnapEnabled);
  const leftCollapsed = useVideoWallEditorStore((s) => s.leftPanelCollapsed);
  const rightCollapsed = useVideoWallEditorStore((s) => s.rightPanelCollapsed);
  const toggleLeftPanel = useVideoWallEditorStore((s) => s.toggleLeftPanel);
  const toggleRightPanel = useVideoWallEditorStore((s) => s.toggleRightPanel);
  const addZone = useVideoWallEditorStore((s) => s.addZone);
  const undo = useVideoWallEditorStore((s) => s.undo);
  const redo = useVideoWallEditorStore((s) => s.redo);
  const canUndo = useVideoWallEditorStore((s) => s.past.length > 0);
  const canRedo = useVideoWallEditorStore((s) => s.future.length > 0);

  useUndoRedoShortcuts(undo, redo);

  const [addTileOpen, setAddTileOpen] = useState<boolean>(false);
  const [gridOpen, setGridOpen] = useState<boolean>(false);

  // Tiles still awaiting their device token — a passive count; the
  // operator-shows-code pairing flow lives in the tile inspector.
  const unpairedTileCount = Object.values(tiles).filter(
    (tile) => tile.status === 'pairing',
  ).length;

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border bg-bg-secondary px-4 py-2.5">
      <Link
        href={layout ? `/video-walls/${layout.id}` : '/video-walls'}
        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
        data-testid="layout-editor-back"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        {t('back')}
      </Link>

      <span
        className="ml-1 mr-auto max-w-[16rem] truncate font-display text-sm font-semibold text-text-primary"
        data-testid="layout-editor-title"
        title={layout?.name}
      >
        {layout?.name ?? ''}
      </span>

      {/* Undo / redo */}
      <EditorToolButton
        ariaLabel={t('undo')}
        onClick={() => undo()}
        disabled={!canUndo}
        data-testid="layout-editor-undo"
      >
        <Undo2 className="h-4 w-4" aria-hidden />
      </EditorToolButton>
      <EditorToolButton
        ariaLabel={t('redo')}
        onClick={() => redo()}
        disabled={!canRedo}
        data-testid="layout-editor-redo"
      >
        <Redo2 className="h-4 w-4" aria-hidden />
      </EditorToolButton>

      <EditorToolbarDivider />

      {/* Add-item actions */}
      <div className="flex items-center gap-1.5">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => addZone()}
          data-testid="layout-editor-add-zone"
        >
          <Square className="h-4 w-4" aria-hidden />
          {t('addZone')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setAddTileOpen(true)}
          disabled={!layout}
          data-testid="layout-editor-add-tile"
        >
          <Monitor className="h-4 w-4" aria-hidden />
          {tTiles('addTile')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setGridOpen(true)}
          disabled={!layout}
          data-testid="layout-editor-grid"
        >
          <Grid3x3 className="h-4 w-4" aria-hidden />
          {t('grid.button')}
        </Button>
        {unpairedTileCount > 0 ? (
          <span
            className="inline-flex items-center gap-1.5 rounded-full bg-status-warning/10 px-2.5 py-0.5 text-xs font-medium text-status-warning"
            title={tTiles('unpairedBadge', { count: unpairedTileCount })}
            data-testid="layout-editor-unpaired-tiles"
          >
            <MonitorSmartphone className="h-3.5 w-3.5" aria-hidden />
            {tTiles('unpairedBadge', { count: unpairedTileCount })}
          </span>
        ) : null}
      </div>

      <EditorToolbarDivider />

      {/* Zoom controls */}
      <EditorZoomControls
        zoom={zoom}
        onZoomIn={() => setZoom(zoom * 1.25)}
        onZoomOut={() => setZoom(zoom / 1.25)}
        onFit={onFit}
        testIds={{
          zoomIn: 'layout-editor-zoom-in',
          zoomOut: 'layout-editor-zoom-out',
          fit: 'layout-editor-zoom-fit',
          label: 'layout-editor-zoom-label',
        }}
      />

      <EditorToolButton
        ariaLabel={snapEnabled ? t('snapOn') : t('snapOff')}
        active={snapEnabled}
        onClick={() => setSnapEnabled(!snapEnabled)}
        data-testid="layout-editor-snap-toggle"
      >
        <Magnet className="h-4 w-4" aria-hidden />
      </EditorToolButton>

      <EditorToolbarDivider />

      <EditorToolButton
        ariaLabel={leftCollapsed ? tPanels('showLeft') : tPanels('hideLeft')}
        active={!leftCollapsed}
        onClick={toggleLeftPanel}
        data-testid="layout-editor-toggle-left-panel"
      >
        <PanelLeft className="h-4 w-4" aria-hidden />
      </EditorToolButton>
      <EditorToolButton
        ariaLabel={rightCollapsed ? tPanels('showRight') : tPanels('hideRight')}
        active={!rightCollapsed}
        onClick={toggleRightPanel}
        data-testid="layout-editor-toggle-right-panel"
      >
        <PanelRight className="h-4 w-4" aria-hidden />
      </EditorToolButton>

      <EditorStatusBadge
        state={saving ? 'saving' : dirty ? 'dirty' : 'saved'}
        labels={{ dirty: t('unsaved'), saving: t('saving'), saved: t('saved') }}
        testId="layout-editor-dirty"
      />

      <VideoWallTourButton />
      <EditorToolButton
        ariaLabel={t('shortcuts.openShortcuts')}
        onClick={() =>
          window.dispatchEvent(new Event(VIDEOWALL_SHORTCUTS_TOGGLE_EVENT))
        }
        data-testid="layout-editor-shortcuts"
      >
        <Keyboard className="h-4 w-4" aria-hidden />
      </EditorToolButton>

      <Button
        variant="primary"
        size="sm"
        onClick={onSave}
        disabled={saving || !dirty}
        data-testid="layout-editor-save"
        data-tour-id="videowall-save"
      >
        {saving ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        ) : (
          <Save className="h-4 w-4" aria-hidden />
        )}
        {saving ? t('saving') : t('save')}
      </Button>

      <AddTileDialog
        open={addTileOpen}
        onOpenChange={setAddTileOpen}
        tileSource={tileSource}
      />
      <GridSetupDialog open={gridOpen} onOpenChange={setGridOpen} />
    </div>
  );
}

/**
 * Help affordance for the video-wall editor (SA-26). Launches the in-context
 * video-wall sub-tour, and AUTO-OFFERS it on the first editor visit (when the
 * `video-wall` tour has never been completed, the nav tour has been seen, and
 * no other tour is running) — mirrors the designer's auto-offer. Non-forcing:
 * a single delayed launch the user can dismiss.
 */
function VideoWallTourButton(): JSX.Element {
  const t = useTranslations('onboarding.videoWall');
  const hydrated = useUIStore((s) => s.hydrated);
  const videoWallCompleted = useUIStore(
    (s) => s.tourCompletion['video-wall'] === true,
  );
  // Persisted "already shown in this browser" flag — the auto-offer fires
  // at most once per browser, ever, even when the tour was abandoned
  // mid-way (so `tourCompletion` never got set). The manual button below
  // doesn't read it and always works.
  const videoWallOffered = useUIStore(
    (s) => s.tourOffered['video-wall'] === true,
  );
  const navCompleted = useUIStore((s) => s.tourCompletion.nav === true);
  const activeTourId = useUIStore((s) => s.activeTourId);
  const launchTour = useUIStore((s) => s.launchTour);

  useEffect(() => {
    if (!hydrated) return;
    if (videoWallCompleted) return;
    if (videoWallOffered) return;
    if (!navCompleted) return;
    if (activeTourId !== null) return;
    const id = window.setTimeout(() => launchTour('video-wall'), 800);
    return () => window.clearTimeout(id);
  }, [
    hydrated,
    videoWallCompleted,
    videoWallOffered,
    navCompleted,
    activeTourId,
    launchTour,
  ]);

  return (
    <EditorToolButton
      ariaLabel={t('launch')}
      onClick={() => launchTour('video-wall', { restart: true })}
      data-testid="layout-editor-tour-button"
    >
      <HelpCircle className="h-4 w-4" aria-hidden />
    </EditorToolButton>
  );
}
