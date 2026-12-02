'use client';

import { useEffect, useMemo, useState } from 'react';
import { type LucideIcon } from 'lucide-react';
import { isWidgetKind, type LayerNode } from '@vewport/shared-types';
import { useDesignEngine } from './DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';
import { WIDGET_CATALOG } from './widget-catalog';

/**
 * Design-time only. Widgets render as a flat coloured box on the Fabric
 * canvas (their real content is data-driven and only resolves on the
 * player). Without a label the designer can't tell a Clock from an RSS
 * feed. This overlay draws a name/type pill over each widget's canvas
 * rect. It is a pure DOM sibling of the canvas — it touches zero
 * engine / serialization / player code, so it cannot regress the
 * authored design or what a screen actually plays.
 */

interface WidgetBox {
  id: string;
  name: string;
  typeLabel: string;
  Icon: LucideIcon;
  left: number;
  top: number;
  width: number;
  height: number;
  rotation: number;
}

function flattenLayers(nodes: LayerNode[], out: LayerNode[]): void {
  for (const node of nodes) {
    out.push(node);
    if (node.children && node.children.length > 0) {
      flattenLayers(node.children, out);
    }
  }
}

interface WidgetLabelOverlayProps {
  /** Design's intrinsic (unzoomed) canvas size, in canvas px. Kept
   *  in the signature for back-compat though no longer used — child
   *  positions go through engine.designToScreen. */
  width: number;
  height: number;
}

export function WidgetLabelOverlay({
  width: _width,
  height: _height,
}: WidgetLabelOverlayProps): JSX.Element | null {
  void _width;
  void _height;
  const engine = useDesignEngine();
  const zoom = useDesignerStore((s) => s.zoom);
  const selectedIds = useDesignerStore((s) => s.selectedIds);
  // Bumped by useEngineStoreSync on add/remove/reorder — drives a
  // recompute when the widget set changes.
  const layerTreeVersion = useDesignerStore((s) => s.layerTreeVersion);
  // Local tick for events the store sync doesn't surface: drop
  // (object:modified) and live manipulation (raw fabric move/scale/
  // rotate), plus pan changes. Read-only — never mutates the canvas.
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!engine) return undefined;
    const bump = (): void => setTick((t) => t + 1);

    engine.on('object:modified', bump);
    engine.on('zoom:changed', bump);
    engine.on('pan:changed', bump);
    engine.on('viewport:changed', bump);

    // Live tracking while the user drags / scales / rotates a widget.
    const fabricCanvas = engine.getCanvas() as unknown as {
      on: (event: string, handler: () => void) => void;
      off: (event: string, handler: () => void) => void;
    };
    fabricCanvas.on('object:moving', bump);
    fabricCanvas.on('object:scaling', bump);
    fabricCanvas.on('object:rotating', bump);

    return () => {
      engine.off('object:modified', bump);
      engine.off('zoom:changed', bump);
      engine.off('pan:changed', bump);
      engine.off('viewport:changed', bump);
      fabricCanvas.off('object:moving', bump);
      fabricCanvas.off('object:scaling', bump);
      fabricCanvas.off('object:rotating', bump);
    };
  }, [engine]);

  const boxes = useMemo<WidgetBox[]>(() => {
    if (!engine) return [];
    // `tick` / `layerTreeVersion` are read so this recomputes on
    // canvas changes; they carry no value themselves.
    void tick;
    void layerTreeVersion;

    const flat: LayerNode[] = [];
    flattenLayers(engine.getLayerTree(), flat);

    const result: WidgetBox[] = [];
    for (const node of flat) {
      if (!isWidgetKind(node.type)) continue;
      if (node.visible === false) continue;
      const entry = WIDGET_CATALOG[node.type];
      const bounds = engine.getElementPreviewBounds(node.id);
      if (!bounds) continue;
      result.push({
        id: node.id,
        name: node.name,
        typeLabel: entry.overlayLabel,
        Icon: entry.OverlayIcon,
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
        height: bounds.height,
        rotation: bounds.rotation,
      });
    }
    return result;
  }, [engine, tick, layerTreeVersion]);

  if (!engine || boxes.length === 0) return null;

  // The overlay fills the canvas pane (viewport-sized). Each child
  // pill is positioned in canvas-local screen pixels via the engine's
  // projection: designToScreen(box.left, box.top) gives the screen
  // top-left, and the size is design × zoom. This stays correct under
  // pan + zoom because both feed through engine.viewportTransform.
  // px (not rem) is intentional — these values map 1:1 to the canvas.

  return (
    <div
      data-testid="widget-label-overlay"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-canvas-label overflow-hidden"
    >
      {boxes.map((box) => {
        if (selectedIds.includes(box.id)) return null;
        const tl = engine.designToScreen(box.left, box.top);
        const { Icon } = box;
        return (
          <div
            key={box.id}
            className="absolute flex items-center justify-center overflow-hidden"
            style={{
              left: tl.x,
              top: tl.y,
              width: box.width * zoom,
              height: box.height * zoom,
              transform:
                box.rotation !== 0 ? `rotate(${box.rotation}deg)` : undefined,
              // The box is anchored at its design top-left (tl =
              // designToScreen(box.left, box.top)), so rotation must pivot
              // about that corner — not the CSS default center — to track
              // the canvas object. Matches TimelinePreviewOverlay.
              transformOrigin: '0 0',
            }}
          >
            <span
              className="flex max-w-full items-center gap-1.5 rounded-full border border-[color:var(--border-1)] bg-[color:color-mix(in_oklch,var(--surface-2)_88%,transparent)] px-2.5 py-1 text-xs font-medium text-[color:var(--text-1)] shadow-sm backdrop-blur-sm"
            >
              <Icon className="h-3.5 w-3.5 shrink-0 text-[color:var(--text-3)]" />
              <span className="truncate">{box.name}</span>
              {box.name.trim().toLowerCase() !==
              box.typeLabel.toLowerCase() ? (
                <span className="shrink-0 text-[color:var(--text-3)]">
                  {box.typeLabel}
                </span>
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}
