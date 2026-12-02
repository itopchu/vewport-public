'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import {
  Eye,
  Magnet,
  PanelLeft,
  PanelRight,
  Redo2,
  Save,
  Undo2,
} from 'lucide-react';
import { Button } from '@/components/shared/button';
import { EditorHelpMenu } from '@/components/shared/editor/EditorHelpMenu';
import { EditorStatusBadge } from '@/components/shared/editor/EditorStatusBadge';
import { EditorToolButton } from '@/components/shared/editor/EditorToolButton';
import { EditorToolbarDivider } from '@/components/shared/editor/EditorToolbarDivider';
import { EditorZoomControls } from '@/components/shared/editor/EditorZoomControls';
import { useUndoRedoShortcuts } from '@/hooks/useUndoRedoShortcuts';
import { useCompositionEditorStore } from '@/stores/compositionEditorStore';
import { useUIStore } from '@/stores/uiStore';
import { COMPOSITION_SHORTCUTS_TOGGLE_EVENT } from './CompositionShortcutsOverlay';

interface CompositionToolbarProps {
  saving: boolean;
  onSave: () => void;
  onFit: () => void;
  onPreview: () => void;
}

export function CompositionToolbar({
  saving,
  onSave,
  onFit,
  onPreview,
}: CompositionToolbarProps): JSX.Element {
  const t = useTranslations('compositions.editor.toolbar');
  const tPanels = useTranslations('editor.panels');
  const tHelp = useTranslations('help');
  const dirty = useCompositionEditorStore((s) => s.dirty);
  const zoom = useCompositionEditorStore((s) => s.zoom);
  const snapEnabled = useCompositionEditorStore((s) => s.snapEnabled);
  const setZoom = useCompositionEditorStore((s) => s.setZoom);
  const setSnapEnabled = useCompositionEditorStore((s) => s.setSnapEnabled);
  const leftCollapsed = useCompositionEditorStore((s) => s.leftPanelCollapsed);
  const rightCollapsed = useCompositionEditorStore((s) => s.rightPanelCollapsed);
  const toggleLeftPanel = useCompositionEditorStore((s) => s.toggleLeftPanel);
  const toggleRightPanel = useCompositionEditorStore((s) => s.toggleRightPanel);
  const undo = useCompositionEditorStore((s) => s.undo);
  const redo = useCompositionEditorStore((s) => s.redo);
  const canUndo = useCompositionEditorStore((s) => s.past.length > 0);
  const canRedo = useCompositionEditorStore((s) => s.future.length > 0);
  const launchTour = useUIStore((s) => s.launchTour);

  useUndoRedoShortcuts(undo, redo);
  useCompositionTourAutoOffer();

  return (
    <div className="flex items-center gap-2 overflow-x-auto border-b border-border bg-bg-secondary px-3 py-2">
      {/* The back affordance + composition name now live in the shared
          topbar breadcrumb — the editor never repeats them. This bar opens
          straight onto the one help control and the save state. */}
      <EditorHelpMenu
        testId="composer-help"
        hintTitle={tHelp('hints.compositionEditor.title')}
        hintBody={tHelp('hints.compositionEditor.body')}
        helpHref="/help#compositions"
        onTour={() => launchTour('composition', { restart: true })}
        onShortcuts={() =>
          window.dispatchEvent(new Event(COMPOSITION_SHORTCUTS_TOGGLE_EVENT))
        }
      />
      <EditorStatusBadge
        state={saving ? 'saving' : dirty ? 'dirty' : 'saved'}
        labels={{ dirty: t('dirty'), saving: t('saving'), saved: t('saved') }}
        testId="composer-status"
      />

      <EditorToolbarDivider />

      {/* Canvas tools sit left-of-centre, exactly like the designer; only
          the panel toggles and the primary Preview/Save actions are pinned
          to the right. */}
      <EditorToolButton
        ariaLabel={t('undo')}
        onClick={undo}
        disabled={!canUndo}
        data-testid="composer-undo"
      >
        <Undo2 className="h-4 w-4" aria-hidden />
      </EditorToolButton>
      <EditorToolButton
        ariaLabel={t('redo')}
        onClick={redo}
        disabled={!canRedo}
        data-testid="composer-redo"
      >
        <Redo2 className="h-4 w-4" aria-hidden />
      </EditorToolButton>

      <EditorToolbarDivider />

      <EditorToolButton
        ariaLabel={snapEnabled ? t('snapOn') : t('snapOff')}
        active={snapEnabled}
        onClick={() => setSnapEnabled(!snapEnabled)}
        data-testid="composer-snap-toggle"
      >
        <Magnet className="h-4 w-4" aria-hidden />
      </EditorToolButton>

      <EditorToolbarDivider />

      <EditorZoomControls
        zoom={zoom}
        onZoomIn={() => setZoom(zoom * 1.25)}
        onZoomOut={() => setZoom(zoom / 1.25)}
        onFit={onFit}
        onReset={() => setZoom(1)}
        testIds={{
          zoomIn: 'composer-zoom-in',
          zoomOut: 'composer-zoom-out',
          fit: 'composer-fit',
          reset: 'composer-zoom-reset',
          label: 'composer-zoom-label',
        }}
      />

      <div className="ml-auto flex items-center gap-1">
        <EditorToolButton
          ariaLabel={leftCollapsed ? tPanels('showLeft') : tPanels('hideLeft')}
          active={!leftCollapsed}
          onClick={toggleLeftPanel}
          data-testid="composer-toggle-left-panel"
        >
          <PanelLeft className="h-4 w-4" aria-hidden />
        </EditorToolButton>
        <EditorToolButton
          ariaLabel={rightCollapsed ? tPanels('showRight') : tPanels('hideRight')}
          active={!rightCollapsed}
          onClick={toggleRightPanel}
          data-testid="composer-toggle-right-panel"
        >
          <PanelRight className="h-4 w-4" aria-hidden />
        </EditorToolButton>

        <EditorToolbarDivider />

        <Button
          variant="secondary"
          size="sm"
          onClick={onPreview}
          data-testid="composer-preview"
        >
          <Eye className="h-4 w-4" />
          <span className="hidden sm:inline">{t('preview')}</span>
        </Button>

        <Button
          onClick={onSave}
          disabled={saving || !dirty}
          data-testid="composer-save"
          data-tour-id="composer-save"
        >
          <Save className="h-4 w-4" />
          {saving ? t('saving') : t('save')}
        </Button>
      </div>
    </div>
  );
}

/**
 * Auto-offer the composition tour on the first visit to the editor — when
 * the `composition` tour has never been completed, the nav tour has been
 * seen, and no other tour is running. Mirrors the designer's auto-offer:
 * a single delayed, fully-dismissible launch. The manual entry point now
 * lives inside {@link EditorHelpMenu}.
 */
function useCompositionTourAutoOffer(): void {
  const hydrated = useUIStore((s) => s.hydrated);
  const compositionCompleted = useUIStore(
    (s) => s.tourCompletion.composition === true,
  );
  // Persisted "already shown in this browser" flag — the auto-offer fires
  // at most once per browser, ever, even when the tour was abandoned
  // mid-way (so `tourCompletion` never got set). The manual entry point in
  // EditorHelpMenu doesn't read it and always works.
  const compositionOffered = useUIStore(
    (s) => s.tourOffered.composition === true,
  );
  const navCompleted = useUIStore((s) => s.tourCompletion.nav === true);
  const activeTourId = useUIStore((s) => s.activeTourId);
  const launchTour = useUIStore((s) => s.launchTour);

  useEffect(() => {
    if (!hydrated) return;
    if (compositionCompleted) return;
    if (compositionOffered) return;
    if (!navCompleted) return;
    if (activeTourId !== null) return;
    const id = window.setTimeout(() => launchTour('composition'), 800);
    return () => window.clearTimeout(id);
  }, [
    hydrated,
    compositionCompleted,
    compositionOffered,
    navCompleted,
    activeTourId,
    launchTour,
  ]);
}
