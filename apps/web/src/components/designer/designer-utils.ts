import { ElementType, isWidgetKind } from '@vewport/shared-types';
import type {
  ShapeKind,
  WidgetPlugin,
  WidgetPluginConfigField,
} from '@vewport/shared-types';
import type { DesignEngine } from '@vewport/design-engine';
import { seedWidgetPluginConfig } from '@vewport/design-engine';

/**
 * Convert a canvas-element-local screen-pixel point to design space
 * via the engine's projection. The host is responsible for converting
 * `event.clientX/Y` (window-relative) to canvas-local first by
 * subtracting `canvas.getBoundingClientRect().left/top`.
 *
 * Kept as a tiny wrapper so the (event, engine, canvasEl) drop path
 * has one named entry point instead of three lines inlined at every
 * caller; the math itself lives in `engine.screenToDesign`.
 */
export function computeCanvasDropCoords(
  event: { clientX: number; clientY: number },
  canvasEl: { getBoundingClientRect: () => { left: number; top: number } },
  engine: DesignEngine,
): { left: number; top: number } {
  const rect = canvasEl.getBoundingClientRect();
  const { x, y } = engine.screenToDesign(
    event.clientX - rect.left,
    event.clientY - rect.top,
  );
  return { left: x, top: y };
}

export const uuidRegex =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// 2% lets 8K layouts (7680×4320) fit on a small laptop viewport in
// the editor (zoomToFit lands ~0.10–0.18 in practice; 0.02 is the
// hard floor used for runaway-prevention only).
export const MIN_ZOOM = 0.02;
// 50× lets operators sub-pixel align on 4K assets. Higher is wasted
// precision: at 50× a 4K source image already shows individual
// source pixels as 50px squares on screen. The new viewportTransform
// zoom model keeps the Fabric canvas DOM at viewport size and culls
// off-screen elements, so 50× is cheap regardless of layout density.
export const MAX_ZOOM = 50;

export function clampZoom(
  value: number,
  min: number = MIN_ZOOM,
  max: number = MAX_ZOOM,
): number {
  if (!Number.isFinite(value) || value <= 0) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function formatZoom(level: number): string {
  return `${Math.round(level * 100)}%`;
}

// ───────────────────── Pannable spacer geometry ─────────────────────
// The designer viewport pans by scrolling an overflow:auto container whose
// scrollable extent is a ghost spacer sized to (designWorld × zoom). At
// fit-to-view zoom the world × zoom can be SMALLER than the viewport, so
// scrollWidth === clientWidth → the browser clamps scroll to 0 and a
// middle/Space drag pans nothing. We grow the spacer by a generous
// SCREEN-PIXEL margin on every side and shift its design-space origin by
// the same margin (in design units) so the two-way scroll ↔ pan binding
// stays exactly consistent — Figma-style "always pannable into the margin".

// Minimum pannable slack (screen px) added around the design world on every
// side. The runtime margin is `max(this, viewport width, viewport height)`;
// this floor guarantees the spacer out-extends the viewport — so
// scrollWidth > clientWidth — even before the viewport DOM is measured
// (SSR / first paint). 768px (48rem at the 16px root) comfortably exceeds a
// phone viewport. This is a scroll-pixel quantity (compared against
// clientWidth/scrollLeft), not a CSS length, so it is a Number.
export const PAN_MARGIN_MIN_PX = 768;

export interface DesignWorldBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface SpacerGeometry {
  /** Spacer width in screen px (scroll container content width). */
  width: number;
  /** Spacer height in screen px (scroll container content height). */
  height: number;
  /** Design-space X of the spacer's left edge (margin-shifted). */
  minX: number;
  /** Design-space Y of the spacer's top edge (margin-shifted). */
  minY: number;
}

/**
 * Compute the ghost-spacer geometry for the given design-world bounds, zoom,
 * and viewport size. The spacer is grown by a uniform pannable margin
 * (`max(PAN_MARGIN_MIN_PX, viewportWidth, viewportHeight)`) on every side,
 * and its `minX/minY` design-space origin is shifted by that same margin
 * expressed in design units — so the scroll ↔ pan conversions below stay in
 * lockstep with the pixel growth.
 *
 * @param zoom MUST be > 0 (callers pass clampZoom output, floored at MIN_ZOOM).
 */
export function computeSpacerGeometry(
  world: DesignWorldBounds,
  zoom: number,
  viewportWidth: number,
  viewportHeight: number,
): SpacerGeometry {
  const marginPx = Math.max(
    PAN_MARGIN_MIN_PX,
    Number.isFinite(viewportWidth) ? viewportWidth : 0,
    Number.isFinite(viewportHeight) ? viewportHeight : 0,
  );
  const marginDesign = marginPx / zoom;
  return {
    width: Math.max(1, (world.maxX - world.minX) * zoom) + marginPx * 2,
    height: Math.max(1, (world.maxY - world.minY) * zoom) + marginPx * 2,
    minX: world.minX - marginDesign,
    minY: world.minY - marginDesign,
  };
}

/**
 * Convert a scroll offset + the spacer's margin-shifted design origin into
 * the engine's panX/panY. Inverse of {@link panToScroll}; both read the same
 * `spacerMinX/Y` so engine pan never desyncs from the scrollbar.
 */
export function scrollToPan(
  scrollLeft: number,
  scrollTop: number,
  zoom: number,
  spacerMinX: number,
  spacerMinY: number,
): { x: number; y: number } {
  return {
    x: -scrollLeft - spacerMinX * zoom,
    y: -scrollTop - spacerMinY * zoom,
  };
}

/** Inverse of {@link scrollToPan}: the scroll offset that produces a pan. */
export function panToScroll(
  panX: number,
  panY: number,
  zoom: number,
  spacerMinX: number,
  spacerMinY: number,
): { left: number; top: number } {
  return {
    left: -panX - spacerMinX * zoom,
    top: -panY - spacerMinY * zoom,
  };
}


export type ToolId = 'select' | 'text' | 'shape' | 'image' | 'video';

export type ElementPanelItemId =
  | 'text.heading'
  | 'text.subheading'
  | 'text.body'
  | 'text.caption'
  | 'media.image'
  | 'media.video'
  | 'shape.rectangle'
  | 'shape.ellipse'
  | 'shape.triangle'
  | 'shape.line'
  | 'shape.arrow'
  | 'shape.star'
  | 'widget.clock'
  | 'widget.weather'
  | 'widget.rss'
  | 'widget.qr'
  | 'widget.html'
  | 'widget.countdown'
  | 'widget.social'
  | 'widget.table'
  | 'widget.calendar'
  | 'widget.fx'
  | 'widget.queue'
  | 'widget.chart'
  | 'widget.menu'
  | 'widget.room'
  | 'widget.bell'
  // ADR 183 — third-party org plugin tiles all share this generic id; the
  // specific plugin travels in `DragPayload.plugin` (they are data-driven, not
  // enum members, so they cannot be a static `widget.*` id per plugin).
  | 'widget.plugin';

/**
 * ADR 183 — the plugin-specific bits carried alongside a `widget.plugin` drag
 * (and by the click-to-add path), so a placed element can be bound to the
 * installed plugin + seeded from its manifest without a second fetch.
 */
export interface WidgetPluginDragData {
  pluginId: string;
  version: string;
  name: string;
  size: { w: number; h: number };
  configSchema: WidgetPluginConfigField[];
}

export interface DragPayload {
  itemId: ElementPanelItemId;
  /** Present only for `itemId === 'widget.plugin'` (ADR 183). */
  plugin?: WidgetPluginDragData;
}

export const DRAG_MIME = 'application/x-vewport-element';

/** Project a `WidgetPlugin` DTO to the drag/insert payload the designer needs. */
export function toWidgetPluginDragData(
  plugin: WidgetPlugin,
): WidgetPluginDragData {
  return {
    pluginId: plugin.id,
    version: plugin.version,
    name: plugin.name,
    size: plugin.size,
    configSchema: plugin.manifest.configSchema,
  };
}

export function toolIdToElementType(
  itemId: ElementPanelItemId,
): { type: ElementType; shapeKind?: ShapeKind; preset?: string } {
  switch (itemId) {
    case 'text.heading':
      return { type: ElementType.TEXT, preset: 'heading' };
    case 'text.subheading':
      return { type: ElementType.TEXT, preset: 'subheading' };
    case 'text.body':
      return { type: ElementType.TEXT, preset: 'body' };
    case 'text.caption':
      return { type: ElementType.TEXT, preset: 'caption' };
    case 'media.image':
      return { type: ElementType.IMAGE };
    case 'media.video':
      return { type: ElementType.VIDEO };
    case 'shape.rectangle':
      return { type: ElementType.SHAPE, shapeKind: 'rectangle' };
    case 'shape.ellipse':
      return { type: ElementType.SHAPE, shapeKind: 'ellipse' };
    case 'shape.triangle':
      return { type: ElementType.SHAPE, shapeKind: 'triangle' };
    case 'shape.line':
      return { type: ElementType.SHAPE, shapeKind: 'line' };
    case 'shape.arrow':
      return { type: ElementType.SHAPE, shapeKind: 'arrow' };
    case 'shape.star':
      return { type: ElementType.SHAPE, shapeKind: 'star' };
    case 'widget.clock':
      return { type: ElementType.WIDGET_CLOCK };
    case 'widget.weather':
      return { type: ElementType.WIDGET_WEATHER };
    case 'widget.rss':
      return { type: ElementType.WIDGET_RSS };
    case 'widget.qr':
      return { type: ElementType.WIDGET_QR };
    case 'widget.html':
      return { type: ElementType.WIDGET_HTML };
    case 'widget.countdown':
      return { type: ElementType.WIDGET_COUNTDOWN };
    case 'widget.social':
      return { type: ElementType.WIDGET_SOCIAL };
    case 'widget.table':
      return { type: ElementType.WIDGET_TABLE };
    case 'widget.calendar':
      return { type: ElementType.WIDGET_CALENDAR };
    case 'widget.fx':
      return { type: ElementType.WIDGET_FX };
    case 'widget.queue':
      return { type: ElementType.WIDGET_QUEUE };
    case 'widget.chart':
      return { type: ElementType.WIDGET_CHART };
    case 'widget.menu':
      return { type: ElementType.WIDGET_MENU };
    case 'widget.room':
      return { type: ElementType.WIDGET_ROOM };
    case 'widget.bell':
      return { type: ElementType.WIDGET_BELL };
    case 'widget.plugin':
      // Data-driven (ADR 183): the concrete plugin is resolved from
      // `DragPayload.plugin`, not from this static map.
      return { type: ElementType.WIDGET_PLUGIN };
  }
}

export interface TextPreset {
  text: string;
  fontSize: number;
  fontWeight: number;
  lineHeight: number;
  width: number;
  height: number;
}

const TEXT_PRESETS: Record<string, TextPreset> = {
  heading: {
    text: 'Heading',
    fontSize: 64,
    fontWeight: 700,
    lineHeight: 1.1,
    width: 600,
    height: 80,
  },
  subheading: {
    text: 'Subheading',
    fontSize: 40,
    fontWeight: 600,
    lineHeight: 1.2,
    width: 500,
    height: 56,
  },
  body: {
    text: 'Body text',
    fontSize: 24,
    fontWeight: 400,
    lineHeight: 1.4,
    width: 400,
    height: 40,
  },
  caption: {
    text: 'Caption',
    fontSize: 16,
    fontWeight: 400,
    lineHeight: 1.4,
    width: 280,
    height: 28,
  },
};

export function getTextPreset(name: string | undefined): TextPreset {
  if (name && name in TEXT_PRESETS) {
    return TEXT_PRESETS[name]!;
  }
  return TEXT_PRESETS.body!;
}

/**
 * Default unscaled width/height for a freshly-spawned element of the given
 * panel item id. Used by click-to-add to compute a "centered on the canvas"
 * spawn coordinate when no element is selected.
 *
 * Numbers here mirror the dimensions used inside `spawnElement` below — keep
 * them in sync. SHAPE/WIDGET defaults fall back to 200x200 because the engine
 * picks the kind-specific default internally.
 */
export function getDefaultElementSize(
  itemId: ElementPanelItemId,
): { width: number; height: number } {
  const mapped = toolIdToElementType(itemId);
  switch (mapped.type) {
    case ElementType.TEXT: {
      const preset = getTextPreset(mapped.preset);
      return { width: preset.width, height: preset.height };
    }
    case ElementType.IMAGE:
      return { width: 320, height: 200 };
    case ElementType.VIDEO:
      return { width: 480, height: 270 };
    case ElementType.SHAPE:
      return { width: 200, height: 200 };
    default:
      // Widgets — engine picks a kind-specific default size internally.
      return { width: 200, height: 200 };
  }
}

/**
 * Add a new element to the canvas at the given canvas-local coords.
 * Returns the new element's stable id, or `null` if the panel item id
 * doesn't map to a spawnable element type (defensive — currently every
 * id in `ElementPanelItemId` does map).
 *
 * Shared by the drag-drop handler in `CanvasViewport` and the
 * click-to-add handler on `ElementPanelItem`.
 */
export function spawnElement(
  engine: DesignEngine,
  itemId: ElementPanelItemId,
  left: number,
  top: number,
): string | null {
  const mapped = toolIdToElementType(itemId);
  switch (mapped.type) {
    case ElementType.TEXT: {
      const preset = getTextPreset(mapped.preset);
      return engine.addElement(ElementType.TEXT, {
        type: ElementType.TEXT,
        x: left,
        y: top,
        text: preset.text,
        fontSize: preset.fontSize,
        fontWeight: preset.fontWeight,
        lineHeight: preset.lineHeight,
        width: preset.width,
        height: preset.height,
      });
    }
    case ElementType.IMAGE:
      return engine.addElement(ElementType.IMAGE, {
        type: ElementType.IMAGE,
        x: left,
        y: top,
        width: 320,
        height: 200,
      });
    case ElementType.VIDEO:
      return engine.addElement(ElementType.VIDEO, {
        type: ElementType.VIDEO,
        x: left,
        y: top,
        width: 480,
        height: 270,
      });
    case ElementType.SHAPE: {
      const shape = mapped.shapeKind ?? 'rectangle';
      // An ellipse defaults to a 1:1 circle so the operator gets a
      // predictable starting shape — the prior 200x120 default looked
      // like an unintended oval. They can stretch it after, but the
      // intent on insert is "drop me a circle."
      const sizeOverride =
        shape === 'ellipse' || shape === 'star'
          ? { width: 200, height: 200 }
          : {};
      return engine.addElement(ElementType.SHAPE, {
        type: ElementType.SHAPE,
        x: left,
        y: top,
        shape,
        ...sizeOverride,
      });
    }
    default:
      // Every widget kind spawns the same way — the engine factory attaches
      // the kind-specific preset config from the shared registry. Guarding on
      // isWidgetKind means a new widget needs no edit here, while a genuinely
      // unknown type still returns null.
      if (isWidgetKind(mapped.type)) {
        return engine.addElement(mapped.type, {
          type: mapped.type,
          x: left,
          y: top,
        });
      }
      return null;
  }
}

/**
 * Below this drawn extent (in design units) a shape drag is treated as a
 * click, not a draw, and the shape spawns at its kind's default size
 * instead of the (sub-pixel) dragged rect. Mirrors the Paint behaviour
 * where a single click drops a default-sized shape.
 */
export const SHAPE_DRAW_MIN_EXTENT = 4;

/**
 * Commit a shape at an explicit design-space rectangle — the drag-to-draw
 * counterpart to {@link spawnElement}'s default-size SHAPE branch. The
 * rect is normalised so a drag in any direction yields a positive-extent
 * shape anchored at its true top-left.
 *
 * A drag smaller than {@link SHAPE_DRAW_MIN_EXTENT} on BOTH axes is a
 * click-without-drag: the shape falls back to its kind's default size,
 * centered on the press point, exactly like a click-to-add. Lines are
 * the one exception — a line has no meaningful "default box", so a tiny
 * line gets a default horizontal extent rather than a 0-length segment.
 *
 * Returns the new element's stable id (callers select + reset the tool).
 */
export function spawnShapeAtRect(
  engine: DesignEngine,
  shape: ShapeKind,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): string {
  const dragW = Math.abs(endX - startX);
  const dragH = Math.abs(endY - startY);
  const isClick = dragW < SHAPE_DRAW_MIN_EXTENT && dragH < SHAPE_DRAW_MIN_EXTENT;

  if (isClick) {
    const def = getDefaultElementSize('shape.rectangle');
    const size =
      shape === 'ellipse'
        ? { width: 200, height: 200 }
        : { width: def.width, height: def.height };
    if (shape === 'line') {
      // A clicked (un-dragged) line gets a sensible horizontal segment
      // rather than a zero-length point the operator can't grab.
      return engine.addElement(ElementType.SHAPE, {
        type: ElementType.SHAPE,
        shape,
        x: startX,
        y: startY,
        width: 200,
        height: 0,
      });
    }
    return engine.addElement(ElementType.SHAPE, {
      type: ElementType.SHAPE,
      shape,
      x: startX - size.width / 2,
      y: startY - size.height / 2,
      width: size.width,
      height: size.height,
    });
  }

  if (shape === 'line') {
    // Preserve the drag direction for a line — it's a 2-point primitive,
    // so width/height carry the vector from the press point to release.
    return engine.addElement(ElementType.SHAPE, {
      type: ElementType.SHAPE,
      shape,
      x: startX,
      y: startY,
      width: endX - startX,
      height: endY - startY,
    });
  }

  const left = Math.min(startX, endX);
  const top = Math.min(startY, endY);
  return engine.addElement(ElementType.SHAPE, {
    type: ElementType.SHAPE,
    shape,
    x: left,
    y: top,
    width: Math.max(1, dragW),
    height: Math.max(1, dragH),
  });
}

/**
 * Cascade-offset (in design coords) applied when click-to-add spawns
 * relative to the currently-selected element. Small enough that two
 * consecutive clicks remain visually adjacent, large enough that the
 * resize handles don't perfectly stack.
 */
export const CLICK_TO_ADD_CASCADE_OFFSET = 16;

/**
 * Click-to-add entry point used by `ElementPanelItem`. Decides where the
 * new element should land:
 *
 *   - If exactly one element is selected, spawn at that element's
 *     top-left + a small cascade offset so consecutive clicks march
 *     diagonally instead of stacking.
 *   - Otherwise (no selection or multi-select), spawn so the new
 *     element's bounding box is centered on the canvas.
 *
 * After spawning, the new element is selected so the Properties panel
 * jumps to it.
 *
 * Returns the new element id, or `null` if nothing was spawned.
 */
export function addElementAtClickPosition(
  engine: DesignEngine,
  itemId: ElementPanelItemId,
  selectedIds: readonly string[],
): string | null {
  let left: number;
  let top: number;

  if (selectedIds.length === 1) {
    const bounds = engine.getElementPreviewBounds(selectedIds[0]!);
    if (bounds) {
      left = bounds.left + CLICK_TO_ADD_CASCADE_OFFSET;
      top = bounds.top + CLICK_TO_ADD_CASCADE_OFFSET;
    } else {
      const size = engine.getCanvasSize();
      const def = getDefaultElementSize(itemId);
      left = size.width / 2 - def.width / 2;
      top = size.height / 2 - def.height / 2;
    }
  } else {
    const size = engine.getCanvasSize();
    const def = getDefaultElementSize(itemId);
    left = size.width / 2 - def.width / 2;
    top = size.height / 2 - def.height / 2;
  }

  const newId = spawnElement(engine, itemId, left, top);
  if (newId) {
    engine.selectElement(newId);
  }
  return newId;
}

/**
 * ADR 183 — spawn a third-party widget plugin element at explicit canvas
 * coords. Parallel to {@link spawnElement} but data-driven: size + seeded
 * config come from the plugin manifest, not the closed `WidgetKind` registry.
 * Returns the new element's stable id.
 */
export function spawnWidgetPlugin(
  engine: DesignEngine,
  plugin: WidgetPluginDragData,
  left: number,
  top: number,
): string {
  return engine.addWidgetPluginElement({
    pluginId: plugin.pluginId,
    version: plugin.version,
    name: plugin.name,
    size: plugin.size,
    config: seedWidgetPluginConfig(plugin.configSchema),
    x: left,
    y: top,
  });
}

/**
 * ADR 183 — click-to-add entry for a plugin tile. Mirrors
 * {@link addElementAtClickPosition} coord logic but uses the plugin's manifest
 * size for centering, then selects the new element.
 */
export function addWidgetPluginAtClickPosition(
  engine: DesignEngine,
  plugin: WidgetPluginDragData,
  selectedIds: readonly string[],
): string {
  let left: number;
  let top: number;

  if (selectedIds.length === 1) {
    const bounds = engine.getElementPreviewBounds(selectedIds[0]!);
    if (bounds) {
      left = bounds.left + CLICK_TO_ADD_CASCADE_OFFSET;
      top = bounds.top + CLICK_TO_ADD_CASCADE_OFFSET;
    } else {
      const size = engine.getCanvasSize();
      left = size.width / 2 - plugin.size.w / 2;
      top = size.height / 2 - plugin.size.h / 2;
    }
  } else {
    const size = engine.getCanvasSize();
    left = size.width / 2 - plugin.size.w / 2;
    top = size.height / 2 - plugin.size.h / 2;
  }

  const newId = spawnWidgetPlugin(engine, plugin, left, top);
  engine.selectElement(newId);
  return newId;
}
