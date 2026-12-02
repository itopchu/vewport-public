'use client';

import { useEffect, useMemo, useState } from 'react';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Undo2,
  Redo2,
  Grid3x3,
  Magnet,
  Ruler,
  Crosshair,
  Group as GroupIcon,
  Ungroup as UngroupIcon,
  Eye,
  Save,
  PanelLeft,
  PanelRight,
  ChevronDown,
} from 'lucide-react';
import { ElementType } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { EditorHelpMenu } from '@/components/shared/editor/EditorHelpMenu';
import { EditorToolButton } from '@/components/shared/editor/EditorToolButton';
import { EditorToolbarDivider } from '@/components/shared/editor/EditorToolbarDivider';
import { EditorZoomControls } from '@/components/shared/editor/EditorZoomControls';
import { useDesignerStore } from '@/stores/designerStore';
import { useUIStore } from '@/stores/uiStore';
import { useDesignEngine } from './DesignerEngineContext';
import { DesignPreviewModal } from './DesignPreviewModal';
import { AutoSaveIndicator } from './AutoSaveIndicator';
import { RenameDesignDialog } from './RenameDesignDialog';
import { SaveAsTemplateDialog } from './SaveAsTemplateDialog';
import { SHORTCUTS_TOGGLE_EVENT } from './KeyboardShortcutsOverlay';
import { triggerDesignerSaveNow } from '@/hooks/useAutoSave';
import { renderDesignDataToBlob } from '@/lib/design-preview';
import { cn } from '@/lib/utils';
import type { DesignerDataAdapter } from './designer-data-adapter';

interface ToolbarProps {
  /**
   * OPTIONAL data seam (additive). When present, the toolbar is in admin mode:
   * rename routes through the audited admin adapter, and the File-menu items
   * with NO admin endpoint (Save version, Save as template) are hidden rather
   * than left to hit the tenant API and fail / eject the admin to /login.
   */
  adapter?: DesignerDataAdapter;
}

/**
 * The designer's single toolbar — the lone strip of chrome above the
 * canvas, matching the composition editor's one-bar layout. It folds in
 * everything the old menu bar carried (save state, the File menu, the
 * design-rename path) so the editor no longer stacks two bars.
 *
 * Designer-only power features (export, versioning, templates, grid
 * quantise) live in one compact "File" dropdown; the shared canvas tools
 * (select, shapes, history, snapping, grouping, zoom, panels) use the
 * same primitives the composition editor does.
 */
export function Toolbar({ adapter }: ToolbarProps = {}): JSX.Element {
  const t = useTranslations('designer.toolbar');
  const tHint = useTranslations('help.hints.designEditor');
  const engine = useDesignEngine();
  const designId = useDesignerStore((s) => s.designId);
  const leftCollapsed = useDesignerStore((s) => s.leftPanelCollapsed);
  const rightCollapsed = useDesignerStore((s) => s.rightPanelCollapsed);
  const toggleLeftPanel = useDesignerStore((s) => s.toggleLeftPanel);
  const toggleRightPanel = useDesignerStore((s) => s.toggleRightPanel);
  const canUndo = useDesignerStore((s) => s.canUndo);
  const canRedo = useDesignerStore((s) => s.canRedo);
  const gridVisible = useDesignerStore((s) => s.gridVisible);
  // The magnet drives SMART snapping (sibling + page edge/centre guides) —
  // the "hard snap" parity with the Composition editor. Grid quantising is
  // a separate concern surfaced in the File menu.
  const smartSnapEnabled = useDesignerStore((s) => s.smartSnapEnabled);
  // Rulers are a pure-UI overlay (CanvasRulers), so their visibility
  // lives in the UI store — not engine/designer state.
  const rulersVisible = useUIStore((s) => s.rulersVisible);
  const toggleRulers = useUIStore((s) => s.toggleRulers);
  const launchTour = useUIStore((s) => s.launchTour);
  const markDirty = useDesignerStore((s) => s.markDirty);
  const selectedIds = useDesignerStore((s) => s.selectedIds);
  const layerTreeVersion = useDesignerStore((s) => s.layerTreeVersion);
  // Live engine-zoom mirror (synced by useEngineStoreSync on
  // 'zoom:changed') + the animated zoom-request channel the Ctrl+0 path
  // routes through CanvasViewport's eased tween.
  const zoom = useDesignerStore((s) => s.zoom);
  const requestZoom = useDesignerStore((s) => s.requestZoom);
  const requestFocusSelection = useDesignerStore(
    (s) => s.requestFocusSelection,
  );
  const [previewOpen, setPreviewOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [saveTplOpen, setSaveTplOpen] = useState(false);

  useDesignerTourAutoOffer();

  const handleSave = (): void => {
    if (!engine) return;
    engine.flushHistory();
    // Same persistence path Ctrl+S and autosave use; the stale stub
    // here only serialized in-memory and never hit the API.
    void triggerDesignerSaveNow()
      .then(() => {
        markDirty(false);
        notify.success(t('savedToast'));
      })
      .catch((error: unknown) => {
        const message =
          error instanceof Error ? error.message : t('unknownError');
        notify.error(t('saveFailedToast', { error: message }));
      });
  };

  const handleUndo = (): void => {
    if (!engine) return;
    void engine.undo();
  };

  const handleRedo = (): void => {
    if (!engine) return;
    void engine.redo();
  };

  const handleToggleGrid = (): void => {
    if (!engine) return;
    engine.toggleGrid(!gridVisible);
  };

  const handleToggleSnap = (): void => {
    if (!engine) return;
    engine.toggleSmartSnap(!smartSnapEnabled);
  };

  const canGroup = selectedIds.length >= 2;
  const selectedGroupId = useMemo<string | null>(() => {
    if (!engine || selectedIds.length !== 1) return null;
    const id = selectedIds[0]!;
    const node = engine.getLayerTree().find((n) => n.id === id);
    return node && node.type === ElementType.GROUP ? id : null;
    // layerTreeVersion invalidates this when the tree changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, selectedIds, layerTreeVersion]);

  const handleGroup = (): void => {
    if (!engine) return;
    try {
      engine.groupSelected();
      notify.success(t('groupedToast'));
    } catch (err: unknown) {
      notify.info(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUngroup = (): void => {
    if (!engine) return;
    try {
      engine.ungroupSelected();
      notify.success(t('ungroupedToast'));
    } catch (err: unknown) {
      notify.info(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFocus = (): void => {
    requestFocusSelection();
  };

  const handlePreview = (): void => {
    setPreviewOpen(true);
  };

  return (
    <div className="flex h-12 items-center gap-1 overflow-x-auto border-b border-border bg-bg-secondary px-2">
      {/* Left cluster — help, save state, and the designer-only File menu.
          The design name + a back button live in the shared topbar
          breadcrumb, never repeated here. */}
      <EditorHelpMenu
        testId="designer-help"
        hintTitle={tHint('title')}
        hintBody={tHint('body')}
        helpHref="/help#designer-basics"
        onTour={() => launchTour('designer', { restart: true })}
        onShortcuts={() =>
          window.dispatchEvent(new Event(SHORTCUTS_TOGGLE_EVENT))
        }
      />
      <AutoSaveIndicator />
      <DesignerFileMenu
        onRename={() => setRenameOpen(true)}
        onSaveAsTemplate={() => setSaveTplOpen(true)}
        adminMode={!!adapter}
      />

      {/* Shapes (and all element creation — text, media, widgets) live in
          the left Elements panel; the toolbar carries only canvas-wide
          tools so the same control never appears twice. */}
      <EditorToolbarDivider />

      <EditorToolButton
        ariaLabel={t('undo')}
        disabled={!canUndo}
        onClick={handleUndo}
      >
        <Undo2 className="h-4 w-4" aria-hidden />
      </EditorToolButton>
      <EditorToolButton
        ariaLabel={t('redo')}
        disabled={!canRedo}
        onClick={handleRedo}
      >
        <Redo2 className="h-4 w-4" aria-hidden />
      </EditorToolButton>

      <EditorToolbarDivider />

      <EditorToolButton
        ariaLabel={gridVisible ? t('gridHide') : t('gridShow')}
        active={gridVisible}
        onClick={handleToggleGrid}
      >
        <Grid3x3 className="h-4 w-4" aria-hidden />
      </EditorToolButton>
      <EditorToolButton
        ariaLabel={smartSnapEnabled ? t('snapOn') : t('snapOff')}
        active={smartSnapEnabled}
        onClick={handleToggleSnap}
      >
        <Magnet className="h-4 w-4" aria-hidden />
      </EditorToolButton>
      <EditorToolButton
        ariaLabel={rulersVisible ? t('rulersHide') : t('rulersShow')}
        active={rulersVisible}
        onClick={toggleRulers}
      >
        <Ruler className="h-4 w-4" aria-hidden />
      </EditorToolButton>

      <EditorToolbarDivider />

      <EditorToolButton
        ariaLabel={canGroup ? t('group') : t('groupDisabled')}
        disabled={!canGroup}
        onClick={handleGroup}
      >
        <GroupIcon className="h-4 w-4" aria-hidden />
      </EditorToolButton>
      <EditorToolButton
        ariaLabel={selectedGroupId ? t('ungroup') : t('ungroupDisabled')}
        disabled={selectedGroupId === null}
        onClick={handleUngroup}
      >
        <UngroupIcon className="h-4 w-4" aria-hidden />
      </EditorToolButton>
      <EditorToolButton ariaLabel={t('focus')} onClick={handleFocus}>
        <Crosshair className="h-4 w-4" aria-hidden />
      </EditorToolButton>

      <EditorToolbarDivider />

      {/* Zoom cluster — wired to the engine through the store's animated
          zoom-request channel (same eased tween + viewport-center
          anchoring as Ctrl+0). 'fit' frames the artboard. */}
      <EditorZoomControls
        zoom={zoom}
        onZoomIn={() => requestZoom({ kind: 'in' })}
        onZoomOut={() => requestZoom({ kind: 'out' })}
        onFit={() => requestZoom({ kind: 'fit' })}
        onReset={() => requestZoom({ kind: 'absolute', level: 1 })}
        testIds={{
          zoomIn: 'designer-zoom-in',
          zoomOut: 'designer-zoom-out',
          fit: 'designer-zoom-fit',
          reset: 'designer-zoom-reset',
          label: 'designer-zoom-label',
        }}
      />

      <div className="ml-auto flex items-center gap-1">
        <EditorToolButton
          ariaLabel={leftCollapsed ? t('elementsShow') : t('elementsHide')}
          onClick={toggleLeftPanel}
          active={!leftCollapsed}
        >
          <PanelLeft className="h-4 w-4" aria-hidden />
        </EditorToolButton>
        <EditorToolButton
          ariaLabel={rightCollapsed ? t('propertiesShow') : t('propertiesHide')}
          onClick={toggleRightPanel}
          active={!rightCollapsed}
        >
          <PanelRight className="h-4 w-4" aria-hidden />
        </EditorToolButton>
        <EditorToolbarDivider />
        <Button
          size="sm"
          variant="ghost"
          onClick={handlePreview}
          disabled={engine === null}
          title={engine === null ? t('previewNotReady') : t('previewTitle')}
          data-testid="designer-preview-trigger"
          className="gap-2"
        >
          <Eye className="h-4 w-4" aria-hidden />
          {t('preview')}
        </Button>
        <Button
          size="sm"
          variant="primary"
          onClick={handleSave}
          className="ml-2"
          data-tour-id="designer-save"
        >
          <Save className="h-4 w-4" aria-hidden /> {t('save')}
        </Button>
      </div>
      <DesignPreviewModal
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        getDesignData={() => {
          const e = engine;
          if (!e) return null;
          return e.serialize();
        }}
      />
      <RenameDesignDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        adapter={adapter}
      />
      {/* Save-as-template has no admin endpoint — only mount it for the tenant
          designer (no adapter); the admin File menu hides the trigger too. */}
      {designId && !adapter && (
        <SaveAsTemplateDialog
          designId={designId}
          open={saveTplOpen}
          onOpenChange={setSaveTplOpen}
        />
      )}
    </div>
  );
}

interface DesignerFileMenuProps {
  onRename: () => void;
  onSaveAsTemplate: () => void;
  /**
   * Admin console (an adapter is present). Hides the File-menu items that have
   * no admin-scoped endpoint — "Save version" and "Save as template" — which
   * would otherwise hit the tenant API and 404 / eject the admin to /login.
   * Rename + Save + export + grid-snap all work cross-org and stay.
   */
  adminMode?: boolean;
}

/**
 * The designer-only "File" dropdown. Houses the power features that have
 * no equivalent in the composition editor — rename, versioning, template
 * capture, PNG/SVG export, and the grid-quantise toggle — so the rest of
 * the toolbar can stay a clean, shared tool strip. Rendered through a
 * Radix portal so it floats above the canvas.
 */
function DesignerFileMenu({
  onRename,
  onSaveAsTemplate,
  adminMode = false,
}: DesignerFileMenuProps): JSX.Element {
  const t = useTranslations('designer.menu');
  const engine = useDesignEngine();
  const designId = useDesignerStore((s) => s.designId);
  const designName = useDesignerStore((s) => s.designName);
  const snapEnabled = useDesignerStore((s) => s.snapEnabled);
  const setSaveVersionDialogOpen = useDesignerStore(
    (s) => s.setSaveVersionDialogOpen,
  );

  const handleSave = (): void => {
    if (!engine) return;
    engine.flushHistory();
    void triggerDesignerSaveNow();
  };

  const handleToggleGridSnap = (): void => {
    if (!engine) return;
    engine.toggleSnapping(!snapEnabled);
  };

  const handleExport = (format: 'png' | 'svg'): void => {
    if (!engine) return;
    const baseName =
      (designName ?? '')
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80) || 'design';

    const triggerDownload = (blob: Blob, ext: string): void => {
      const url = URL.createObjectURL(blob);
      try {
        const a = document.createElement('a');
        a.href = url;
        a.download = `${baseName}.${ext}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    };

    const run = async (): Promise<void> => {
      try {
        if (format === 'png') {
          // Export the FULL design at native resolution via an off-screen
          // render — `engine.exportAsImage` on the live canvas would only
          // capture the current viewport (cropped + zoom-dependent).
          const blob = await renderDesignDataToBlob(engine.serialize(), {
            format: 'png',
            maxLongEdge: null,
          });
          triggerDownload(blob, 'png');
        } else {
          const svg = engine.exportAsSVG();
          triggerDownload(new Blob([svg], { type: 'image/svg+xml' }), 'svg');
        }
        notify.success(t('exportedFilename', { baseName, format }));
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        notify.error(t('exportFailed', { message }));
      }
    };
    void run();
  };

  const handleRename = (): void => {
    if (!designId) {
      notify.error(t('renameSaveFirst'));
      return;
    }
    onRename();
  };

  const handleSaveAsTemplate = (): void => {
    if (!designId) {
      notify.error(t('saveDesignBeforeTemplate'));
      return;
    }
    onSaveAsTemplate();
  };

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          data-testid="designer-file-menu"
          className="inline-flex h-9 shrink-0 items-center gap-1 rounded-md px-2.5 text-sm font-medium text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted data-[state=open]:bg-bg-tertiary data-[state=open]:text-text-primary"
        >
          {t('fileMenuLabel')}
          <ChevronDown className="h-3.5 w-3.5" aria-hidden />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={6}
          className={cn(
            'z-dropdown min-w-[13rem] rounded-md border border-[color:var(--border-2)] bg-[color:var(--surface-1)] p-1 shadow-2xl',
            'data-[state=open]:animate-in data-[state=closed]:animate-out',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
          )}
        >
          <FileMenuItem onSelect={handleRename}>
            {t('renameMenuItem')}
          </FileMenuItem>
          <FileMenuItem onSelect={handleSave}>{t('saveMenuItem')}</FileMenuItem>
          {/* Versioning + templates have no admin-scoped endpoint — hide them in
              the admin editor (they would hit the tenant API and fail). */}
          {!adminMode && (
            <>
              <FileMenuItem onSelect={() => setSaveVersionDialogOpen(true)}>
                {t('saveVersionMenuItem')}
              </FileMenuItem>
              <FileMenuItem onSelect={handleSaveAsTemplate}>
                {t('saveAsTemplateMenuItem')}
              </FileMenuItem>
            </>
          )}
          <FileMenuSeparator />
          <FileMenuItem onSelect={() => handleExport('png')}>
            {t('exportPngMenuItem')}
          </FileMenuItem>
          <FileMenuItem onSelect={() => handleExport('svg')}>
            {t('exportSvgMenuItem')}
          </FileMenuItem>
          <FileMenuSeparator />
          <FileMenuItem onSelect={handleToggleGridSnap}>
            {snapEnabled
              ? t('disableSnapToGridMenuItem')
              : t('enableSnapToGridMenuItem')}
          </FileMenuItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function FileMenuItem({
  onSelect,
  children,
}: {
  onSelect: () => void;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <DropdownMenu.Item
      onSelect={onSelect}
      className="cursor-pointer rounded px-2 py-1.5 text-sm text-text-secondary outline-none transition-colors data-[highlighted]:bg-bg-tertiary data-[highlighted]:text-text-primary"
    >
      {children}
    </DropdownMenu.Item>
  );
}

function FileMenuSeparator(): JSX.Element {
  return <DropdownMenu.Separator className="my-1 h-px bg-[color:var(--border-1)]" />;
}

/**
 * Auto-offer the designer tour on the first designer visit — when the
 * `designer` tour has never been completed, the nav tour has been seen,
 * and no other tour is running. The manual entry point now lives inside
 * {@link EditorHelpMenu}.
 */
function useDesignerTourAutoOffer(): void {
  const hydrated = useUIStore((s) => s.hydrated);
  const designerCompleted = useUIStore(
    (s) => s.tourCompletion.designer === true,
  );
  // Persisted "already shown in this browser" flag — the auto-offer fires
  // at most once per browser, ever, even when the tour was abandoned
  // mid-way (so `tourCompletion` never got set). The manual entry point in
  // EditorHelpMenu doesn't read it and always works.
  const designerOffered = useUIStore((s) => s.tourOffered.designer === true);
  const navCompleted = useUIStore((s) => s.tourCompletion.nav === true);
  const activeTourId = useUIStore((s) => s.activeTourId);
  const launchTour = useUIStore((s) => s.launchTour);

  useEffect(() => {
    if (!hydrated) return;
    if (designerCompleted) return;
    if (designerOffered) return;
    if (!navCompleted) return;
    if (activeTourId !== null) return;
    const id = window.setTimeout(() => launchTour('designer'), 800);
    return () => window.clearTimeout(id);
  }, [
    hydrated,
    designerCompleted,
    designerOffered,
    navCompleted,
    activeTourId,
    launchTour,
  ]);
}
