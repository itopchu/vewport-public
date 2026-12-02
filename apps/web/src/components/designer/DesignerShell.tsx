'use client';

import { useEffect } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  PanelLeftOpen,
  PanelRightOpen,
} from 'lucide-react';
import { EditorDeviceGate } from '@/components/shared/editor/EditorDeviceGate';
import { DesignerEngineProvider } from './DesignerEngineContext';
import { Toolbar } from './Toolbar';
import { ElementPanel } from './ElementPanel';
import { CanvasViewport } from './CanvasViewport';
import { RightPanel } from './RightPanel';
import { ConflictResolutionDialog } from './ConflictResolutionDialog';
import { KeyboardShortcutsOverlay } from './KeyboardShortcutsOverlay';
import { SaveVersionDialog } from './SaveVersionDialog';
import { TimelinePanel } from './timeline/TimelinePanel';
import { PanelResizer } from './PanelResizer';
import { useEngineStoreSync } from '@/hooks/useEngineStoreSync';
import { useKeyboard } from '@/hooks/useKeyboard';
import { useAlignmentGuides } from '@/hooks/useAlignmentGuides';
import { useAutoSave } from '@/hooks/useAutoSave';
import { useThumbnailCapture } from '@/hooks/useThumbnailCapture';
import { useDesignLoader } from '@/hooks/useDesignLoader';
import { useRegisterOrgFonts } from '@/hooks/useOrgFonts';
import { useBreadcrumbLabel } from '@/hooks/useBreadcrumbLabel';
import { useAutoCollapseDesignerPanels } from '@/hooks/useAutoCollapseDesignerPanels';
import { useDesignerStore } from '@/stores/designerStore';
import {
  LEFT_PANEL_MAX,
  LEFT_PANEL_MIN,
  RIGHT_PANEL_MAX,
  RIGHT_PANEL_MIN,
  useUIStore,
} from '@/stores/uiStore';
import { useDesignEngine } from './DesignerEngineContext';
import { AdminMediaSourceProvider } from './AdminMediaSourceContext';
import type { DesignerDataAdapter } from './designer-data-adapter';
import { cn } from '@/lib/utils';

interface DesignerShellProps {
  designId: string;
  /**
   * OPTIONAL data seam (additive). When omitted, the designer loads/saves via
   * the tenant functions EXACTLY as today — no behaviour change. When provided
   * (admin console), all load/save/flush route through the adapter.
   */
  adapter?: DesignerDataAdapter;
  /**
   * OPTIONAL target org id for the media picker (admin mode). When set, the
   * picker fetches that org's media through the admin endpoint instead of the
   * tenant `activeOrgId`-scoped list. Omit for the normal tenant designer.
   */
  adminMediaOrgId?: string;
}

const FALLBACK_WIDTH = 1920;
const FALLBACK_HEIGHT = 1080;

export function DesignerShell({
  designId,
  adapter,
  adminMediaOrgId,
}: DesignerShellProps): JSX.Element {
  // The shared EditorDeviceGate is SSR-safe: it renders the gate by
  // default and lets a client matchMedia effect promote to the real
  // shell once the viewport is known — so the full designer (and its 5
  // transpiled packages) never mounts on a narrow client, even for a
  // single frame.
  return (
    <EditorDeviceGate testId="designer-device-gate">
      <AdminMediaSourceProvider orgId={adminMediaOrgId ?? null}>
        <DesignerEngineProvider>
          <DesignerShellInner designId={designId} adapter={adapter} />
        </DesignerEngineProvider>
      </AdminMediaSourceProvider>
    </EditorDeviceGate>
  );
}

function DesignerShellInner({
  designId,
  adapter,
}: DesignerShellProps): JSX.Element {
  const { design, loading, error, notFound } = useDesignLoader(designId, adapter);
  const resetForNewDesign = useDesignerStore((s) => s.resetForNewDesign);

  useEffect(() => {
    resetForNewDesign(designId);
  }, [designId, resetForNewDesign]);

  if (loading) {
    return (
      <div
        className="flex h-full w-full items-center justify-center bg-bg-primary text-text-secondary"
        data-testid="designer-loading"
      >
        <div className="flex items-center gap-3">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span>Loading design…</span>
        </div>
      </div>
    );
  }

  if (notFound) {
    return (
      <div
        className="flex h-full w-full items-center justify-center bg-bg-primary"
        data-testid="designer-not-found"
      >
        <div className="flex max-w-md flex-col items-center gap-3 text-center">
          <AlertTriangle className="h-8 w-8 text-status-warning" />
          <p className="text-lg font-semibold text-text-primary">
            Design not found
          </p>
          <p className="text-sm text-text-secondary">
            This design may have been deleted or you don&apos;t have access to
            it.
          </p>
        </div>
      </div>
    );
  }

  if (error || !design) {
    return (
      <div
        className="flex h-full w-full items-center justify-center bg-bg-primary"
        data-testid="designer-error"
      >
        <div className="flex max-w-md flex-col items-center gap-3 text-center">
          <AlertTriangle className="h-8 w-8 text-status-error" />
          <p className="text-lg font-semibold text-text-primary">
            Could not load design
          </p>
          <p className="text-sm text-text-secondary">{error ?? 'Unknown error'}</p>
        </div>
      </div>
    );
  }

  return <DesignerShellReady design={design} adapter={adapter} />;
}

/** Width of the folded sidebar rail, in rem. Wide enough for a chevron
 *  + a visual hint that elements live behind it, narrow enough to give
 *  the canvas back most of the horizontal real estate. */
const FOLDED_RAIL_REM = 2.75;

function DesignerShellReady({
  design,
  adapter,
}: {
  design: NonNullable<ReturnType<typeof useDesignLoader>['design']>;
  adapter?: DesignerDataAdapter;
}): JSX.Element {
  const engine = useDesignEngine();
  const leftHidden = useDesignerStore((s) => s.leftPanelCollapsed);
  const rightHidden = useDesignerStore((s) => s.rightPanelCollapsed);
  const timelineOpen = useDesignerStore((s) => s.timelineOpen);

  const leftWidth = useUIStore((s) => s.designerLeftPanelWidth);
  const rightWidth = useUIStore((s) => s.designerRightPanelWidth);
  const setLeftWidth = useUIStore((s) => s.setDesignerLeftPanelWidth);
  const setRightWidth = useUIStore((s) => s.setDesignerRightPanelWidth);
  const leftFolded = useUIStore((s) => s.designerLeftPanelFolded);
  const rightFolded = useUIStore((s) => s.designerRightPanelFolded);
  const toggleLeftFolded = useUIStore((s) => s.toggleDesignerLeftPanelFolded);
  const toggleRightFolded = useUIStore((s) => s.toggleDesignerRightPanelFolded);

  useEngineStoreSync(engine);
  useKeyboard(engine);
  useAlignmentGuides(engine);
  useAutoSave(design.id, adapter);
  useThumbnailCapture(design.id, adapter);
  useBreadcrumbLabel(design.name);
  useAutoCollapseDesignerPanels();
  // ADR 179 — fetch + register the org's brand fonts so the canvas renders
  // text in the real face (org families are also awaited by ensureFontsReady).
  useRegisterOrgFonts();

  const width = design.width > 0 ? design.width : FALLBACK_WIDTH;
  const height = design.height > 0 ? design.height : FALLBACK_HEIGHT;
  const background = design.canvasData?.backgroundColor ?? '#ffffff';

  return (
    <div className="flex h-full w-full flex-col bg-bg-primary">
      <Toolbar adapter={adapter} />
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1">
          {leftHidden ? null : leftFolded ? (
            <FoldedRail
              side="left"
              onExpand={toggleLeftFolded}
              icon={<PanelLeftOpen className="h-[1.125rem] w-[1.125rem]" />}
              label="Elements"
              testId="designer-left-rail"
            />
          ) : (
            <>
              <aside
                data-tour-id="designer-elements-panel"
                style={{ width: leftWidth }}
                className="flex-shrink-0 border-r border-border bg-bg-secondary"
              >
                <ElementPanel onFold={toggleLeftFolded} />
              </aside>
              <PanelResizer
                side="left"
                width={leftWidth}
                minWidth={LEFT_PANEL_MIN}
                maxWidth={LEFT_PANEL_MAX}
                onWidth={setLeftWidth}
                ariaLabel="Resize element panel"
              />
            </>
          )}
          <CanvasViewport
            width={width}
            height={height}
            backgroundColor={background}
            initialCanvasData={design.canvasData}
          />
          {rightHidden ? null : rightFolded ? (
            <FoldedRail
              side="right"
              onExpand={toggleRightFolded}
              icon={<PanelRightOpen className="h-[1.125rem] w-[1.125rem]" />}
              label="Properties"
              testId="designer-right-rail"
            />
          ) : (
            <>
              <PanelResizer
                side="right"
                width={rightWidth}
                minWidth={RIGHT_PANEL_MIN}
                maxWidth={RIGHT_PANEL_MAX}
                onWidth={setRightWidth}
                ariaLabel="Resize properties panel"
              />
              <aside
                data-tour-id="designer-properties-panel"
                style={{ width: rightWidth }}
                className="flex-shrink-0 border-l border-border bg-bg-secondary"
              >
                <RightPanel onFold={toggleRightFolded} />
              </aside>
            </>
          )}
        </div>
        {timelineOpen && <TimelinePanel />}
      </div>
      <ConflictResolutionDialog designId={design.id} adapter={adapter} />
      <SaveVersionDialog designId={design.id} />
      <KeyboardShortcutsOverlay />
    </div>
  );
}

interface FoldedRailProps {
  side: 'left' | 'right';
  onExpand: () => void;
  icon: React.ReactNode;
  label: string;
  testId: string;
}

/**
 * Thin icon rail that replaces a fully-hidden panel when folded. The
 * single chevron click re-expands the panel back to its persisted
 * width. Stays a real, visible vertical strip so a first-time operator
 * always sees that something (elements / properties) lives there —
 * "where did my elements go?" was the most reported issue with the
 * prior `w-0` collapse.
 */
function FoldedRail({
  side,
  onExpand,
  icon,
  label,
  testId,
}: FoldedRailProps): JSX.Element {
  const Chevron = side === 'left' ? ChevronRight : ChevronLeft;
  return (
    <aside
      data-testid={testId}
      style={{ width: `${FOLDED_RAIL_REM}rem` }}
      className={cn(
        'flex flex-shrink-0 flex-col items-center gap-2 bg-bg-secondary py-2',
        side === 'left'
          ? 'border-r border-border'
          : 'border-l border-border',
      )}
    >
      <button
        type="button"
        onClick={onExpand}
        aria-label={`Expand ${label.toLowerCase()} panel`}
        title={`Expand ${label.toLowerCase()} panel`}
        className="flex h-8 w-8 items-center justify-center rounded-md text-text-secondary hover:bg-bg-tertiary hover:text-text-primary"
      >
        <Chevron className="h-[1.125rem] w-[1.125rem]" />
      </button>
      <button
        type="button"
        onClick={onExpand}
        aria-label={`Expand ${label.toLowerCase()} panel`}
        title={`Expand ${label.toLowerCase()} panel`}
        className="flex h-8 w-8 items-center justify-center rounded-md text-text-secondary hover:bg-bg-tertiary hover:text-text-primary"
      >
        {icon}
      </button>
      <div
        className="mt-1 select-none text-2xs font-medium uppercase tracking-wide text-text-tertiary"
        style={{ writingMode: 'vertical-rl' as const }}
      >
        {label}
      </div>
    </aside>
  );
}
