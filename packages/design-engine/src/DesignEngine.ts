import * as fabric from 'fabric';
import type { FabricObject } from 'fabric';
import {
  AnimationCategory,
  DEFAULT_BACKGROUND_COLOR,
  ElementType,
  type AnimationSpec,
  type CustomAnimationSpec,
  type CustomKeyframe,
  type DesignAnimations,
  type DesignData,
  type DesignEngineEvent,
  type DesignEngineOptions,
  type ElementAnimations,
  type ElementConfig,
  type LayerNode,
  type OptimizedImageVariants,
} from '@vewport/shared-types';

import { AnimationManager } from './animations/AnimationManager';
import { MediaUrlCache, type SignedMediaUrlResult } from './MediaUrlCache';
import {
  attachElementData,
  mustReadElementData,
  readElementData,
} from './elements/BaseElement';
import { createElementFromConfig } from './elements/registry';
import {
  createWidgetPluginElement,
  type CreateWidgetPluginElementParams,
} from './elements/WidgetPluginElement';
import {
  applyImageFitAndRadius,
  clearCanonicalSrcOverride,
  clearImagePlaceholder,
  installCanonicalSrcOverride,
} from './elements/ImageElement';
import {
  displayTargetWidthPx,
  pickDisplayVariantUrl,
} from './media-variant-picker';
import { GridManager } from './GridManager';
import { HistoryManager } from './HistoryManager';
import { LayerManager } from './LayerManager';
import { SelectionManager, type Alignment, type DistributeAxis } from './SelectionManager';
import { SerializationManager } from './SerializationManager';
import { TypedEventBus, type EventHandler } from './events';

/**
 * Axis-aligned, unrotated content rect of a Fabric object expressed
 * in canvas-local coordinates. Consumers (the DOM-overlay preview
 * layer in `apps/web`) compose this with the `rotation` value via
 * CSS `transform: rotate(...)` keyed off `transform-origin: 0 0` to
 * match Fabric's default 'left/top' origin.
 *
 * Width/height already include the object's `scaleX`/`scaleY`.
 */
export interface ElementPreviewBounds {
  left: number;
  top: number;
  width: number;
  height: number;
  rotation: number;
}

/**
 * Sidecar style channels written by `previewElementStyle`. Only the
 * fields the caller passed during the live preview are populated;
 * unset fields are simply absent so the overlay can fall through to
 * its CSS defaults.
 */
export interface ElementPreviewStyle {
  opacity?: number;
  transform?: string;
  backgroundColor?: string;
  filter?: string;
  boxShadow?: string;
}

/**
 * Read the `previewStyle.opacity` sidecar (written by
 * `previewElementStyle`) off a Fabric object, if present. Returns the
 * finite numeric opacity, or `null` when no preview opacity is stashed.
 * Used by `serialize()` to detect that the live `object.opacity` is a
 * transient preview value and should not be persisted.
 */
function readPreviewOpacity(object: fabric.Object): number | null {
  const data = (object as unknown as { data?: { previewStyle?: unknown } }).data;
  if (!data || typeof data !== 'object') return null;
  const previewStyle = data.previewStyle;
  if (!previewStyle || typeof previewStyle !== 'object') return null;
  const opacity = (previewStyle as Record<string, unknown>).opacity;
  if (typeof opacity === 'number' && Number.isFinite(opacity)) return opacity;
  return null;
}

function narrowPreviewStyle(
  raw: Record<string, unknown>,
): ElementPreviewStyle {
  const out: ElementPreviewStyle = {};
  if (typeof raw.opacity === 'number' && Number.isFinite(raw.opacity)) {
    out.opacity = raw.opacity;
  }
  if (typeof raw.transform === 'string') {
    out.transform = raw.transform;
  }
  if (typeof raw.backgroundColor === 'string') {
    out.backgroundColor = raw.backgroundColor;
  }
  if (typeof raw.filter === 'string') {
    out.filter = raw.filter;
  }
  if (typeof raw.boxShadow === 'string') {
    out.boxShadow = raw.boxShadow;
  }
  return out;
}

/**
 * Editor-only pasteboard breathing room (design px) added around the
 * union of the artboard and all element bounds. Elements dragged off
 * the artboard stay visible and selectable within this margin. The
 * pasteboard never affects serialization or the player — the artboard
 * guide rect is excludeFromExport and the player clips to width×height.
 *
 * Kept deliberately modest and CLAMPED (no longer scaling with the
 * design's own width/height): a 1080p artboard used to get ~1920px of
 * dead border on each side, so the page floated as a tiny island in an
 * enormous grey void. A small clamped margin makes the artboard read as
 * a centered page (matching the composition canvas) while still leaving
 * room to park an element just off-canvas.
 */
const PASTEBOARD_MARGIN_MIN = 120;
const PASTEBOARD_MARGIN_MAX = 400;

// The pasteboard backdrop and the artboard page FRAME are both drawn in
// the DOM now (host CSS `--bg-canvas-pasteboard` for the backdrop; the
// `shadow-2xl ring-1 ring-border` wrapper in CanvasMount for the frame),
// so the former in-Fabric `PASTEBOARD_COLOR` / `ARTBOARD_BORDER` raw
// colours are gone — keeping chrome in the DOM lets it honour the
// semantic-token theme and stay out of serialization.

/**
 * Selection chrome. High-contrast indigo against both the dark
 * pasteboard AND the grid overlay (which used to swallow the default
 * blue borders). Corner controls are filled and outlined so they pop
 * regardless of theme. Theme-independent on purpose — these draw on
 * the Fabric canvas and don't have access to the CSS variable system.
 *
 * Vewport brand blue (#265fe0 — OKLCH hue 263, the same hue as the
 * `--accent` token) is the accent the rest of the designer chrome uses, so
 * selected objects feel cohesive with the surrounding toolbar/properties UI.
 *
 * These are literals rather than `var(--accent)` because Fabric paints to a
 * canvas and cannot resolve CSS custom properties. Keep them in step with
 * `--hue-brand`; `scripts/design/check-brand-hue.mjs` enforces the hue band.
 */
const SELECTION_BORDER_COLOR = '#265fe0';
const SELECTION_CORNER_FILL = '#ffffff';
const SELECTION_CORNER_STROKE = '#265fe0';

/**
 * Fill applied to a shape deserialized without one. Same brand blue as the
 * selection chrome today, but a deliberately separate constant: retuning
 * selection chrome must not silently repaint every shape on every canvas.
 */
const DEFAULT_SHAPE_FILL = '#265fe0';

/**
 * Visual ("look") properties a format-painter copies between elements — these
 * are fabric property names, so they apply straight through
 * {@link DesignEngine.updateElementProperties}. Geometry / position / text
 * content are intentionally excluded. On paste only the props valid for the
 * TARGET's element type are set (so `fill` carries a shape colour onto text,
 * `opacity` carries everywhere, etc.).
 */
const STYLE_PROPS: Partial<Record<ElementType, readonly string[]>> = {
  [ElementType.TEXT]: [
    'opacity',
    'fontFamily',
    'fontSize',
    'fontWeight',
    'fontStyle',
    'textAlign',
    'fill',
    'lineHeight',
    'charSpacing',
    'textBackgroundColor',
    'underline',
    'linethrough',
  ],
  [ElementType.SHAPE]: ['opacity', 'fill', 'stroke', 'strokeWidth', 'rx', 'ry'],
  [ElementType.IMAGE]: ['opacity'],
  [ElementType.VIDEO]: ['opacity'],
};

/** A captured element "look", for the copy/paste-style (format painter) flow. */
export interface ElementStyle {
  elementType: ElementType;
  props: Record<string, unknown>;
}

/**
 * An element's fill, decoded for the Properties panel to author. Either a solid
 * CSS colour or a 2-stop linear gradient. `angle` is the UI-facing direction in
 * degrees: 0 = left→right, 90 = top→bottom, clockwise (screen space). The
 * player derives the identical CSS angle from the stored gradient coords, so
 * the editor and the screen render the same direction.
 */
export type ElementFill =
  | { kind: 'solid'; color: string }
  | {
      kind: 'gradient';
      angle: number;
      stops: { offset: number; color: string }[];
    };

/** A Fabric fill value that is a serialised/live gradient object (has stops). */
function isGradientFillObject(
  fill: unknown,
): fill is { colorStops?: { offset?: number; color?: string }[] } {
  return (
    typeof fill === 'object' &&
    fill !== null &&
    Array.isArray((fill as { colorStops?: unknown }).colorStops)
  );
}

/** The first stop's colour of a gradient object — the player's collapse rule
 * for SVG-painted shapes (mirrors the renderer's `resolveSvgFill`). */
function gradientFirstStopColor(fill: unknown): string | null {
  if (!isGradientFillObject(fill)) return null;
  const first = (fill.colorStops ?? []).find(
    (s): s is { offset?: number; color: string } => typeof s?.color === 'string',
  );
  return first?.color ?? null;
}

/** Normalise a CSS colour string to `#rrggbb` where we can, so the Properties
 * panel's hex-only colour inputs can display/edit a stop that entered from an
 * imported design as `rgb()`/`rgba()` or a 3-digit hex. Unparseable values
 * (named colours, etc.) pass through unchanged. */
function normaliseStopColor(color: string): string {
  const c = color.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(c);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(c);
  if (rgb) {
    const hex = (n: string): string =>
      Math.max(0, Math.min(255, parseInt(n, 10))).toString(16).padStart(2, '0');
    return `#${hex(rgb[1]!)}${hex(rgb[2]!)}${hex(rgb[3]!)}`;
  }
  return color;
}

export class DesignEngine {
  private readonly canvas: fabric.Canvas;
  private readonly bus = new TypedEventBus();

  private readonly layerManager: LayerManager;
  private readonly historyManager: HistoryManager;
  private readonly gridManager: GridManager;
  private readonly selectionManager: SelectionManager;
  private readonly serializationManager: SerializationManager;
  private readonly animationManager: AnimationManager;

  private width: number;
  private height: number;
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private disposed = false;

  // Pasteboard: design-space (0,0) maps to this pixel offset inside the
  // (oversized) canvas element. Consumers (rulers, widget overlay, drop
  // mapping, focus) read it via getArtboardOffsetPx() so the origin
  // lives in exactly one place.
  private viewportWidthPx = 0;
  private viewportHeightPx = 0;
  // Editor-only chrome: a mid-grey backdrop (host CSS) fills the whole
  // pasteboard world; the artboard "page" rect sits on top painting the
  // design's own background. The page FRAME (border + lift shadow) is
  // drawn in the DOM by CanvasMount's CanvasFrame, not on the canvas.
  // The guide rect is excludeFromExport and carries no element data, so
  // serialization / layer tree / history / player are untouched.
  private pasteboardBackdrop: fabric.Rect | null = null;
  private artboardGuide: fabric.Rect | null = null;
  private applyingViewport = false;

  // Drill-in: the group currently in "isolation" so a child can be
  // selected/edited individually. interactive/subTargetCheck are
  // toggled transiently and never serialized (see serialize()).
  private isolatedGroup: fabric.Group | null = null;

  private readonly fabricHandlers: Array<[string, (e: unknown) => void]> = [];

  // Optional URL cache for per-client signed media URLs. Wired by the
  // host (apps/web) so the engine can keep canvas-bound images fresh
  // past the 1 h signed-URL TTL without depending on a fetcher itself
  // (this package is React-free and has no http client). When null,
  // setImageSrcFromMedia falls back to the URL the caller already has;
  // refresh-driven rebinds are skipped.
  private mediaUrlCache: MediaUrlCache | null = null;
  private boundMediaIds = new Set<string>();

  constructor(canvasElement: HTMLCanvasElement, options: DesignEngineOptions) {
    if (!Number.isFinite(options.width) || options.width <= 0) {
      throw new Error('DesignEngine: options.width must be > 0');
    }
    if (!Number.isFinite(options.height) || options.height <= 0) {
      throw new Error('DesignEngine: options.height must be > 0');
    }

    this.width = options.width;
    this.height = options.height;
    // Default the viewport to the design's intrinsic size so anything
    // calling setZoom / zoomToFit before the host has mounted (and
    // called setViewportSize) gets sensible numbers instead of /0.
    this.viewportWidthPx = options.width;
    this.viewportHeightPx = options.height;

    this.canvas = new fabric.Canvas(canvasElement, {
      width: options.width,
      height: options.height,
      // `backgroundColor` holds the design's own page colour — it is the
      // SERIALIZED value (SerializationManager reads/writes it) and the
      // fill the artboardGuide page rect mirrors. It must NOT be PAINTED
      // as an opaque canvas-wide backdrop, or it covers the grey CSS
      // pasteboard the host provides (var(--bg-canvas-pasteboard)) and
      // makes the Designs canvas look unlike the Compositions canvas.
      // The Fabric canvas spans the whole viewport, so painting the page
      // colour fills the entire pasteboard. Decouple paint from value:
      // keep the value here, suppress the paint via _renderBackground
      // below, and let the artboardGuide rect be the sole page painter.
      backgroundColor: options.backgroundColor ?? DEFAULT_BACKGROUND_COLOR,
      preserveObjectStacking: true,
      // Group-select (rubber-band) rectangle. Fabric's default is a faint
      // translucent blue that washes out against the grey pasteboard +
      // grid overlay, so the drag-select indicator reads as "nothing
      // happened". Bump the fill alpha and widen the border so the
      // marquee is unmistakable on an empty canvas. (Pairs with the
      // `.canvas-container .upper-canvas` z-index lift in globals.css that
      // keeps this layer above the page-frame / grid / widget-label
      // overlays.)
      selectionColor: 'rgba(99, 102, 241, 0.3)',
      selectionBorderColor: SELECTION_BORDER_COLOR,
      selectionLineWidth: 1.5,
    });

    // Suppress Fabric's canvas-wide background paint. `canvas.backgroundColor`
    // stays the serialized design page colour (round-trip + player render are
    // untouched — those read the property, they don't depend on the paint),
    // but Fabric's _renderBackground would fill the ENTIRE viewport-sized
    // canvas with it, hiding the grey pasteboard the host paints in CSS.
    // Overriding it to a no-op makes the artboardGuide rect at (0,0)-(W,H)
    // the only thing that paints the page colour, so the design shows as a
    // framed page floating on the grey pasteboard — matching Compositions.
    (
      this.canvas as unknown as { _renderBackground: () => void }
    )._renderBackground = (): void => {
      /* no-op: the artboardGuide rect paints the page; the host CSS paints
         the pasteboard. The serialized backgroundColor is never painted. */
    };

    // High-contrast selection chrome on every object created on this
    // canvas. Mutating fabric.Object.prototype is the idiomatic Fabric
    // way to set per-app defaults; doing it here (not at module load)
    // keeps the mutation tied to a real engine instance for tests.
    fabric.FabricObject.ownDefaults.borderColor = SELECTION_BORDER_COLOR;
    fabric.FabricObject.ownDefaults.borderScaleFactor = 2;
    fabric.FabricObject.ownDefaults.cornerColor = SELECTION_CORNER_FILL;
    fabric.FabricObject.ownDefaults.cornerStrokeColor = SELECTION_CORNER_STROKE;
    fabric.FabricObject.ownDefaults.cornerStyle = 'circle';
    fabric.FabricObject.ownDefaults.cornerSize = 9;
    fabric.FabricObject.ownDefaults.transparentCorners = false;

    this.gridManager = new GridManager({
      gridSize: options.gridSize,
      snapToGrid: options.snapToGrid,
      showRulers: options.showRulers,
    });
    this.layerManager = new LayerManager(this.canvas, this.bus);
    // AnimationManager is constructed BEFORE HistoryManager because the
    // history delegates close over it on every snapshot/restore.
    this.animationManager = new AnimationManager(this.bus);
    this.historyManager = new HistoryManager(this.canvas, this.bus, {
      limit: options.historyLimit,
      debounceMs: options.historyDebounceMs,
      captureExtra: (): DesignAnimations =>
        this.animationManager.getDesignAnimations(),
      restoreExtra: (payload: unknown): void => {
        // Payload is opaque to HistoryManager. Type-narrow before
        // feeding it into AnimationManager so a malformed blob
        // (e.g. from a future schema or a legacy snapshot) resolves
        // to "no animations" rather than throwing inside undo/redo.
        if (payload === null || payload === undefined) {
          this.animationManager.loadFromDesignAnimations(null);
          return;
        }
        if (typeof payload !== 'object') {
          this.animationManager.loadFromDesignAnimations(null);
          return;
        }
        const maybe = payload as { byElementId?: unknown };
        if (!maybe.byElementId || typeof maybe.byElementId !== 'object') {
          this.animationManager.loadFromDesignAnimations(null);
          return;
        }
        this.animationManager.loadFromDesignAnimations(
          payload as DesignAnimations,
        );
      },
    });
    this.selectionManager = new SelectionManager(
      this.canvas,
      this.bus,
      () => this.getCanvasSize(),
    );
    this.serializationManager = new SerializationManager(
      this.canvas,
      this.layerManager,
    );

    this.wireFabricEvents();
    this.applyViewport();
    this.historyManager.reset();
  }

  // ---- Lifecycle ----

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    // Release every cache binding this engine still holds. We walk the
    // canvas (rather than just boundMediaIds) because an object can
    // hold the same mediaId on multiple elements and each one took its
    // own refcount.
    if (this.mediaUrlCache) {
      for (const obj of this.canvas.getObjects()) {
        this.releaseElementMediaBinding(obj);
      }
      this.boundMediaIds.clear();
    }
    this.historyManager.cancelPendingCapture();
    for (const [name, handler] of this.fabricHandlers) {
      this.canvas.off(name as keyof fabric.CanvasEvents, handler as never);
    }
    this.fabricHandlers.length = 0;
    this.animationManager.clearAll();
    this.bus.clear();
    this.canvas.dispose();
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  // ---- Element operations ----

  addElement(type: ElementType, config?: Partial<ElementConfig>): string {
    const merged = { ...(config ?? {}), type } as ElementConfig;
    const { object, id } = createElementFromConfig(merged);
    this.canvas.add(object);
    this.canvas.requestRenderAll();
    this.bus.emit('layers:changed');
    return id;
  }

  /**
   * ADR 183 — place a third-party widget plugin element (SW3). Data-driven from
   * the plugin manifest (size + `configSchema` defaults), so it bypasses the
   * closed `WidgetKind` registry used by {@link addElement}. Renders as a
   * placeholder box in the designer; the sandboxed iframe render is player-only.
   */
  addWidgetPluginElement(params: CreateWidgetPluginElementParams): string {
    const { object, id } = createWidgetPluginElement(params);
    this.canvas.add(object);
    this.canvas.requestRenderAll();
    this.bus.emit('layers:changed');
    return id;
  }

  removeElement(id: string): void {
    const obj = this.layerManager.getObjectById(id);
    if (!obj) {
      throw new Error(`removeElement: no element with id ${id}`);
    }
    // Release the media URL cache binding (if any) BEFORE the object
    // leaves the canvas — canvasHoldsMediaId is the post-remove check.
    this.releaseElementMediaBinding(obj);
    this.canvas.remove(obj);
    // Drop any animation specs attached to this element so stale entries
    // don't survive into the next save.
    this.animationManager.clearElement(id);
    this.bus.emit('layers:changed');
  }

  duplicateElement(id: string): string {
    const obj = this.layerManager.getObjectById(id);
    if (!obj) {
      throw new Error(`duplicateElement: no element with id ${id}`);
    }
    const data = mustReadElementData(obj);
    const serialized = JSON.parse(
      JSON.stringify(obj.toObject(['data'])),
    ) as Record<string, unknown>;

    // Clones re-serialize through fabric's loadFromJSON on the active
    // canvas via a 1-object array; simpler: recreate via registry. The
    // rebuilt config carries every type-specific property (text styling,
    // image/video src + objectFit/borderRadius, the full videoConfig,
    // widget config) so the clone is a faithful copy — not a blank
    // placeholder of the right type.
    const copyConfig = this.rebuildConfig(data.elementType, serialized);
    const id2 = this.addElement(data.elementType, {
      ...copyConfig,
      name: `${data.layerName} copy`,
    } as Partial<ElementConfig>);
    const newObj = this.layerManager.getObjectById(id2);
    if (newObj) {
      newObj.set({
        left: (obj.left ?? 0) + 16,
        top: (obj.top ?? 0) + 16,
      });
      newObj.setCoords();
      // Re-bind any media reference (image src / mediaId, video src +
      // mediaId + posterUrl, external embed) onto the CLONE so it renders
      // identically and a serialize/deserialize round-trip preserves the
      // binding. Reads the source's serialized `data` blob — fabric's
      // toObject(['data']) carries the mirrored src/mediaId/videoConfig.
      this.rebindClonedMedia(
        newObj,
        data.elementType,
        (serialized.data as Record<string, unknown> | undefined) ?? {},
        serialized,
      );
    }
    // Copy the source element's animation specs (entrance / exit /
    // emphasis array) onto the NEW element id so the duplicate animates
    // exactly like its source. Deep-cloned so later edits to either
    // element's specs stay independent.
    this.copyElementAnimations(id, id2);
    return id2;
  }

  /**
   * Re-attach a cloned element's media reference. Carries the mirrored
   * `data.{src,mediaId,posterUrl,videoConfig,isEmbed,embedUrl}` channels
   * from the source onto the freshly-created clone, then — when a
   * mediaId is present — acquires a fresh URL-cache refcount under that
   * id so the clone participates in expiry-driven refreshes and its
   * eventual {@link removeElement} release is balanced. For images the
   * pixel buffer is loaded so the canvas paints the picture rather than
   * an empty placeholder; for videos/embeds the renderer reads `data`
   * on its next paint.
   *
   * The whole media path is best-effort and never throws back into the
   * synchronous duplicate flow: the clone always exists with the right
   * `data`, and a transient URL fetch failure simply leaves the
   * caller-carried URL in place (matching {@link setImageSrcFromMedia}).
   */
  private rebindClonedMedia(
    clone: FabricObject,
    type: ElementType,
    sourceData: Record<string, unknown>,
    serialized: Record<string, unknown>,
  ): void {
    const src =
      typeof sourceData.src === 'string'
        ? sourceData.src
        : typeof serialized.src === 'string'
          ? serialized.src
          : undefined;
    const mediaId =
      typeof sourceData.mediaId === 'string' && sourceData.mediaId.length > 0
        ? sourceData.mediaId
        : undefined;

    if (type === ElementType.IMAGE) {
      if (src === undefined) return;
      // Carry the mediaId immediately so a serialize before the async
      // pixel load completes still round-trips the binding.
      if (mediaId !== undefined) {
        this.mergeElementData(clone, { src, mediaId });
        void this.loadClonedImage(clone, mediaId, src);
      } else {
        this.mergeElementData(clone, { src });
        void this.loadClonedImageSrc(clone, src);
      }
      return;
    }

    if (type === ElementType.VIDEO) {
      // The full videoConfig snapshot (src, autoplay, loop, muted,
      // volume, posterUrl, isEmbed, embedUrl) is the renderer's source of
      // truth; the sibling top-level data.* mirrors what the properties
      // form reads. Carry both verbatim from the source.
      const videoConfig =
        typeof sourceData.videoConfig === 'object' &&
        sourceData.videoConfig !== null
          ? { ...(sourceData.videoConfig as Record<string, unknown>) }
          : undefined;
      const patch: Record<string, unknown> = {};
      if (src !== undefined) patch.src = src;
      if (mediaId !== undefined) patch.mediaId = mediaId;
      if (typeof sourceData.posterUrl === 'string') {
        patch.posterUrl = sourceData.posterUrl;
      }
      if (sourceData.isEmbed === true) {
        patch.isEmbed = true;
        if (typeof sourceData.embedUrl === 'string') {
          patch.embedUrl = sourceData.embedUrl;
        }
      }
      if (videoConfig !== undefined) patch.videoConfig = videoConfig;
      if (Object.keys(patch).length > 0) {
        this.mergeElementData(clone, patch);
      }
      // Acquire a fresh URL-cache refcount for the cloned mediaId so the
      // refresh scheduler keeps the duplicate's URL alive too. Best
      // effort — the clone already carries the caller's URL.
      if (mediaId !== undefined) {
        void this.acquireClonedBinding(clone, mediaId);
      }
      this.canvas.requestRenderAll();
      this.bus.emit('canvas:modified');
    }
  }

  /**
   * Merge a patch into a fabric object's `data` blob without clobbering
   * the layer fields ({@link attachElementData} already wrote on
   * creation). Mirrors the merge pattern used by {@link setImageSrc} and
   * {@link bindMediaToElement}.
   */
  private mergeElementData(
    obj: FabricObject,
    patch: Record<string, unknown>,
  ): void {
    const data =
      (obj as FabricObject & { data?: Record<string, unknown> }).data ?? {};
    (obj as FabricObject & { data?: Record<string, unknown> }).set({
      data: { ...data, ...patch },
    });
  }

  /**
   * Acquire a URL-cache binding for a cloned non-image element and patch
   * its `data.src` with the (possibly fresher) signed URL. No-op when no
   * cache is attached. Swallows acquire failures via the cache's own
   * `onError` channel — the clone keeps the URL it was created with.
   */
  private async acquireClonedBinding(
    obj: FabricObject,
    mediaId: string,
  ): Promise<void> {
    if (!this.mediaUrlCache) return;
    try {
      const result = await this.mediaUrlCache.acquire(mediaId);
      if (this.disposed) return;
      this.boundMediaIds.add(mediaId);
      this.mergeElementData(obj, { src: result.url });
      this.canvas.requestRenderAll();
    } catch {
      // acquire() already routed the error through the cache's onError
      // handler. The clone renders the URL it was duplicated with; a
      // later acquireMediaBindings() sweep gets another chance to bind.
    }
  }

  /**
   * Load a cloned IMAGE element's pixel buffer from a media asset,
   * acquiring a fresh URL-cache refcount under the cloned mediaId so the
   * refresh scheduler keeps the duplicate alive and its eventual
   * removeElement release is balanced. Falls back to the source URL when
   * no cache is attached or the acquire fails.
   */
  private async loadClonedImage(
    obj: FabricObject,
    mediaId: string,
    fallbackUrl: string,
  ): Promise<void> {
    let url = fallbackUrl;
    if (this.mediaUrlCache) {
      try {
        const result = await this.mediaUrlCache.acquire(mediaId);
        url = result.url;
        this.boundMediaIds.add(mediaId);
      } catch {
        // Acquire failed — render the fallback URL and skip the refresh
        // binding (matches setImageSrcFromMedia's contract).
      }
    }
    await this.loadClonedImageSrc(obj, url);
  }

  /**
   * Swap a cloned FabricImage's pixel source while preserving its
   * rendered design-space size. Mirrors {@link setImageSrc} but operates
   * directly on the object (the clone is already on the canvas). Safe to
   * call after dispose — it bails before touching the canvas.
   */
  private async loadClonedImageSrc(
    obj: FabricObject,
    url: string,
  ): Promise<void> {
    if (this.disposed) return;
    if (!(obj instanceof fabric.FabricImage)) return;
    const renderedWidth = (obj.width ?? 0) * (obj.scaleX ?? 1);
    const renderedHeight = (obj.height ?? 0) * (obj.scaleY ?? 1);
    try {
      await obj.setSrc(url);
    } catch {
      // A broken/expired URL leaves the placeholder; the binding still
      // round-trips so a later refresh can repaint. Don't reject — the
      // clone exists and renders the right chrome.
      return;
    }
    if (this.disposed) return;
    clearImagePlaceholder(obj);
    // Fit the clone's pixels into the snapshotted slot honouring its
    // inherited objectFit/borderRadius — same contract as setImageSrc, so a
    // duplicated cover/contain/rounded image keeps its fit instead of
    // snapping to FILL.
    const data =
      (obj as fabric.FabricImage & { data?: Record<string, unknown> }).data ??
      {};
    const objectFit =
      data.objectFit === 'cover' ||
      data.objectFit === 'contain' ||
      data.objectFit === 'fill'
        ? data.objectFit
        : 'cover';
    const borderRadius =
      typeof data.borderRadius === 'number' ? data.borderRadius : 0;
    const persistedW = typeof data.fitSlotW === 'number' ? data.fitSlotW : 0;
    const persistedH = typeof data.fitSlotH === 'number' ? data.fitSlotH : 0;
    const slotWidth =
      persistedW > 0 ? persistedW : renderedWidth > 0 ? renderedWidth : obj.width || 1;
    const slotHeight =
      persistedH > 0 ? persistedH : renderedHeight > 0 ? renderedHeight : obj.height || 1;
    applyImageFitAndRadius(
      obj,
      { width: slotWidth, height: slotHeight },
      objectFit,
      borderRadius,
    );
    obj.setCoords();
    this.mergeElementData(obj, {
      src: url,
      fitSlotW: slotWidth,
      fitSlotH: slotHeight,
    });
    this.canvas.requestRenderAll();
    this.bus.emit('canvas:modified');
  }

  /**
   * Deep-copy every animation spec from `sourceId` onto `targetId` so a
   * duplicated element animates exactly like its source. Entrance / exit
   * single slots and the emphasis array are all carried; specs are
   * structurally cloned so subsequent edits to either element stay
   * independent. No-op when the source has no animations.
   */
  private copyElementAnimations(sourceId: string, targetId: string): void {
    const source = this.animationManager.getElementAnimations(sourceId);
    if (source.entrance) {
      this.animationManager.setElementAnimation(
        targetId,
        AnimationCategory.ENTRANCE,
        this.cloneAnimationSpec(source.entrance),
      );
    }
    if (source.exit) {
      this.animationManager.setElementAnimation(
        targetId,
        AnimationCategory.EXIT,
        this.cloneAnimationSpec(source.exit),
      );
    }
    if (source.emphasis && source.emphasis.length > 0) {
      this.animationManager.setEmphasisArray(
        targetId,
        source.emphasis.map((spec) => this.cloneAnimationSpec(spec)),
      );
    }
  }

  /** Structural deep-clone of an animation spec (preset or custom). */
  private cloneAnimationSpec(spec: AnimationSpec): AnimationSpec {
    return JSON.parse(JSON.stringify(spec)) as AnimationSpec;
  }

  getElement(id: string): FabricObject | null {
    return this.layerManager.getObjectById(id);
  }

  /**
   * Enter inline text-editing on a Textbox element — the double-click-to-edit
   * affordance the canvas host wires to a double-click on a text object. A
   * no-op for non-text elements (returns false). Selects the element first so
   * the Properties panel follows, then hands off to fabric's native editing;
   * the textbox's existing `editing:exited` / `changed` handlers keep autosave
   * + the empty-removal behaviour intact. Returns true when editing started.
   */
  enterTextEditing(id: string): boolean {
    const obj = this.layerManager.findObjectByIdDeep(id);
    if (!obj) return false;
    const tb = obj as FabricObject & { enterEditing?: () => void };
    if (typeof tb.enterEditing !== 'function') return false;
    this.selectElement(id);
    this.canvas.setActiveObject(obj);
    tb.enterEditing();
    this.canvas.requestRenderAll();
    return true;
  }

  private styleClipboard: ElementStyle | null = null;

  /** Capture an element's visual style (look) for the format-painter. */
  copyElementStyle(id: string): ElementStyle | null {
    const obj = this.layerManager.getObjectById(id);
    if (!obj) return null;
    const elementType = readElementData(obj)?.elementType;
    if (!elementType) return null;
    const keys = STYLE_PROPS[elementType];
    if (!keys) return null;
    const props: Record<string, unknown> = {};
    for (const k of keys) {
      const v = (obj as unknown as Record<string, unknown>)[k];
      if (v !== undefined) props[k] = v;
    }
    return { elementType, props };
  }

  /**
   * Apply a captured style to elements, keeping only the props valid for each
   * target's own type (a no-op for a target type the style map doesn't cover).
   */
  applyElementStyle(ids: readonly string[], style: ElementStyle): void {
    for (const id of ids) {
      const obj = this.layerManager.getObjectById(id);
      if (!obj) continue;
      const targetType = readElementData(obj)?.elementType;
      if (!targetType) continue;
      const allowed = STYLE_PROPS[targetType];
      if (!allowed) continue;
      const filtered: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(style.props)) {
        if (allowed.includes(k)) filtered[k] = v;
      }
      // Parity guard: a gradient fill renders faithfully ONLY on the
      // div-painted shapes (rect, ellipse). Triangle/line/polygon paint via
      // SVG, where the renderer collapses a gradient to its first stop. So if
      // the format painter would drop a gradient onto an SVG-painted shape,
      // collapse it to that same first-stop solid HERE — the editor then shows
      // exactly what the screen will, instead of a gradient the player can't
      // reproduce. (The authoring panel already gates the toggle the same way.)
      if (
        targetType === ElementType.SHAPE &&
        'fill' in filtered &&
        isGradientFillObject(filtered.fill)
      ) {
        const fabricType = (obj as { type?: string }).type;
        const paritySafe = fabricType === 'rect' || fabricType === 'ellipse';
        if (!paritySafe) {
          filtered.fill = gradientFirstStopColor(filtered.fill) ?? '#000000';
        }
      }
      if (Object.keys(filtered).length > 0) {
        this.updateElementProperties(id, filtered);
      }
    }
  }

  /**
   * Copy the look of the single selected element into the style clipboard
   * (the format-painter "copy properties"). Returns false unless exactly one
   * styleable element is selected.
   */
  copyStyleFromSelection(): boolean {
    const sel = this.selectionManager.getSelected();
    if (sel.length !== 1) return false;
    const id = readElementData(sel[0]!)?.id;
    if (!id) return false;
    const style = this.copyElementStyle(id);
    if (!style) return false;
    this.styleClipboard = style;
    return true;
  }

  /**
   * Apply the style clipboard to every selected element ("paste properties").
   * Returns false when nothing has been copied or nothing is selected.
   */
  pasteStyleToSelection(): boolean {
    if (!this.styleClipboard) return false;
    const ids = this.selectionManager
      .getSelected()
      .map((o) => readElementData(o)?.id)
      .filter((x): x is string => typeof x === 'string');
    if (ids.length === 0) return false;
    this.applyElementStyle(ids, this.styleClipboard);
    return true;
  }

  hasStyleClipboard(): boolean {
    return this.styleClipboard !== null;
  }

  /**
   * Read an element's fill as a structured descriptor the Properties panel can
   * edit. A plain string is a solid colour; a Fabric gradient object is decoded
   * to its stops + UI angle (0 = left→right, clockwise). Returns null when the
   * element is gone, and an opaque-black solid when the fill is unreadable so
   * the UI always has a value to show.
   */
  getElementFill(id: string): ElementFill | null {
    const obj = this.layerManager.getObjectById(id);
    if (!obj) return null;
    const fill = (obj as unknown as { fill?: unknown }).fill;
    if (typeof fill === 'string') return { kind: 'solid', color: fill };
    if (fill && typeof fill === 'object') {
      const g = fill as {
        colorStops?: { offset?: number; color?: string }[];
        coords?: { x1?: number; y1?: number; x2?: number; y2?: number };
      };
      if (Array.isArray(g.colorStops)) {
        const stops = g.colorStops
          .filter(
            (s): s is { offset?: number; color: string } =>
              typeof s?.color === 'string',
          )
          .map((s) => ({ offset: s.offset ?? 0, color: normaliseStopColor(s.color) }))
          .sort((a, b) => a.offset - b.offset);
        const c = g.coords ?? {};
        const dx = (c.x2 ?? 1) - (c.x1 ?? 0);
        const dy = (c.y2 ?? 0) - (c.y1 ?? 0);
        const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
        return {
          kind: 'gradient',
          angle: ((Math.round(deg) % 360) + 360) % 360,
          stops,
        };
      }
    }
    return { kind: 'solid', color: '#000000' };
  }

  /**
   * Paint an element with a 2-stop linear gradient at `angle` degrees (0 =
   * left→right, 90 = top→bottom, clockwise). Coordinates are stored in
   * PERCENTAGE units so the gradient tracks the element on resize, and the
   * direction round-trips to the player verbatim — the renderer derives the
   * same CSS angle from these coords. Routed through `updateElementProperties`
   * so undo/redo, autosave, and re-render behave exactly like a solid change.
   */
  setElementGradient(
    id: string,
    angle: number,
    stops: readonly { offset: number; color: string }[],
  ): void {
    const rad = (angle * Math.PI) / 180;
    const hx = Math.cos(rad) / 2;
    const hy = Math.sin(rad) / 2;
    const gradient = new fabric.Gradient({
      type: 'linear',
      gradientUnits: 'percentage',
      coords: { x1: 0.5 - hx, y1: 0.5 - hy, x2: 0.5 + hx, y2: 0.5 + hy },
      colorStops: stops.map((s) => ({ offset: s.offset, color: s.color })),
    });
    this.updateElementProperties(id, { fill: gradient });
  }

  getSelectedElements(): FabricObject[] {
    return this.selectionManager.getSelected();
  }

  selectElement(id: string): void {
    const obj = this.layerManager.findObjectByIdDeep(id);
    if (!obj) return;
    const parent = (obj as FabricObject & { group?: fabric.Group }).group;
    const parentIsManagedGroup =
      parent != null &&
      readElementData(parent)?.elementType === ElementType.GROUP;
    if (parent && parentIsManagedGroup) {
      // Nested child → enter the parent group's isolation so the child
      // can be the active object individually.
      this.enterGroupIsolation(parent, obj);
      return;
    }
    this.exitGroupIsolation();
    this.selectionManager.selectById(id);
  }

  selectAll(): void {
    this.exitGroupIsolation();
    this.selectionManager.selectAll();
  }

  /**
   * Select an explicit set of elements by id — the Layers panel's
   * modifier-click multi-select. Exits group isolation first (like
   * {@link selectAll}) so the resulting ActiveSelection lives at the
   * canvas root. One id collapses to a single selection; an empty
   * list clears the selection.
   */
  selectElements(ids: readonly string[]): void {
    this.exitGroupIsolation();
    this.selectionManager.selectByIds(ids);
  }

  deselectAll(): void {
    this.exitGroupIsolation();
    this.selectionManager.deselectAll();
  }

  /**
   * Put `group` into isolation so `child` can be selected/edited on its
   * own. interactive/subTargetCheck are required by Fabric to target a
   * nested object; they are reset by exitGroupIsolation and stripped
   * before serialization, so a saved design never carries them and a
   * plain single-click keeps selecting the whole group.
   */
  private enterGroupIsolation(
    group: fabric.Group,
    child: FabricObject,
  ): void {
    if (this.isolatedGroup && this.isolatedGroup !== group) {
      this.exitGroupIsolation();
    }
    group.set({ subTargetCheck: true, interactive: true });
    this.isolatedGroup = group;
    this.canvas.setActiveObject(child);
    this.canvas.requestRenderAll();
    this.bus.emit('selection:changed', { target: child });
  }

  private exitGroupIsolation(): void {
    if (!this.isolatedGroup) return;
    this.isolatedGroup.set({ subTargetCheck: false, interactive: false });
    this.isolatedGroup = null;
  }

  updateElementProperties(id: string, props: Record<string, unknown>): void {
    const obj = this.layerManager.getObjectById(id);
    if (!obj) {
      throw new Error(`updateElementProperties: no element with id ${id}`);
    }
    // Preserve the engine's `data` field unless caller overrides it.
    const next = { ...props };
    if ('data' in next && next.data && typeof next.data === 'object') {
      // trust caller
    } else {
      delete next.data;
    }
    // Rotation must pivot at the element CENTER, exactly like the
    // on-canvas mtr handle (Fabric's default `centeredRotation: true`).
    // A plain `set({ angle })` spins around the origin point (left/top
    // for shapes/text), so the properties-panel slider visibly orbited
    // elements instead of rotating them in place. `rotate()` pivots at
    // center and recomputes left/top back into the object's own origin
    // representation — originX/originY and serialization are unchanged.
    if (typeof next.angle === 'number' && Number.isFinite(next.angle)) {
      obj.rotate(next.angle);
      delete next.angle;
    }
    if (Object.keys(next).length > 0) {
      obj.set(next);
    }
    obj.setCoords();
    this.canvas.requestRenderAll();
    this.bus.emit('canvas:modified');
  }

  /**
   * Hydrate an Image element with real pixels from a URL. The picker
   * flow used to only update `data.src`, which the renderer ignores —
   * the renderer (and fabric's own serializer) reads `obj.src`. Result:
   * blank canvas + image lost on refresh. This loads the URL into an
   * HTMLImageElement, swaps it onto the FabricImage, and preserves the
   * element's design-space size by re-deriving scaleX/scaleY against
   * the new intrinsic image dimensions.
   *
   * `canonicalUrl` (Preview-tier program W3) is the URL that must survive
   * into `serialize()`/`data.src` — normally identical to `url`, but
   * {@link setImageSrcFromMedia} and {@link applyMediaUrlRefresh} pass a
   * smaller display-tier variant as `url` while keeping `canonicalUrl` as
   * the full-resolution original, so the live pixel buffer is light while
   * the persisted design data (and therefore the player / PNG export,
   * which both re-deserialize from the persisted `src`) is unchanged. See
   * `elements/ImageElement.ts`'s `installCanonicalSrcOverride` for the
   * serialization-side half of this contract.
   */
  async setImageSrc(
    id: string,
    url: string,
    canonicalUrl: string = url,
  ): Promise<void> {
    const obj = this.layerManager.getObjectById(id);
    if (!obj) {
      throw new Error(`setImageSrc: no element with id ${id}`);
    }
    if (!(obj instanceof fabric.FabricImage)) {
      throw new Error(`setImageSrc: element ${id} is not an image`);
    }
    // Snapshot the element's *rendered* width/height in design space so
    // we can re-derive scale against the new image's intrinsic size and
    // the picker doesn't visually resize the element.
    const renderedWidth = (obj.width ?? 0) * (obj.scaleX ?? 1);
    const renderedHeight = (obj.height ?? 0) * (obj.scaleY ?? 1);

    // Use fabric's own loader (no forced crossOrigin) — signed media URLs
    // commonly don't advertise CORS, and setting `crossOrigin='anonymous'`
    // up front makes the browser reject the load entirely. Without it the
    // <img> loads fine for rendering; the only cost is that
    // `canvas.toDataURL()` would taint, which the designer's preview path
    // doesn't use. fabric.setSrc → loadImage → setElement updates both
    // `_element` and `_originalElement` so getSrc() / toObject() emit the
    // real URL on the next serialize.
    await obj.setSrc(url);
    // Real pixels are in — drop the authoring-only placeholder fill (and
    // its serialization-stripping toObject override) so the element
    // renders and serializes like any other bound image.
    clearImagePlaceholder(obj);

    // Fit the freshly-loaded intrinsic pixels INTO the element's design-space
    // slot honouring the operator's Fit (cover/contain/fill) + Radius. The
    // slot (snapshotted above) is fixed; applyImageFitAndRadius sets
    // scale/crop/clipPath so the editor canvas renders what the player will.
    // (Previously this forced an independent scaleX/scaleY = FILL regardless
    // of objectFit — the bug that made the Fit control a lie.)
    const data =
      (obj as fabric.FabricImage & { data?: Record<string, unknown> }).data ??
      {};
    const objectFit =
      data.objectFit === 'cover' ||
      data.objectFit === 'contain' ||
      data.objectFit === 'fill'
        ? data.objectFit
        : 'cover';
    const borderRadius =
      typeof data.borderRadius === 'number' ? data.borderRadius : 0;
    // Prefer a previously-persisted slot (survives a contain reload, where
    // the live box is the image rect not the slot); else the snapshot.
    const persistedW = typeof data.fitSlotW === 'number' ? data.fitSlotW : 0;
    const persistedH = typeof data.fitSlotH === 'number' ? data.fitSlotH : 0;
    const slotWidth =
      persistedW > 0 ? persistedW : renderedWidth > 0 ? renderedWidth : obj.width || 1;
    const slotHeight =
      persistedH > 0 ? persistedH : renderedHeight > 0 ? renderedHeight : obj.height || 1;
    applyImageFitAndRadius(
      obj,
      { width: slotWidth, height: slotHeight },
      objectFit,
      borderRadius,
    );
    obj.setCoords();

    // Mirror the CANONICAL src into `data` (not necessarily the loaded
    // `url` — see the class doc on `canonicalUrl` above) so consumers
    // reading `data.src` (e.g. the properties form's controlled input)
    // always see the true original, and persist the slot so fit toggles +
    // reloads keep the operator's drawn box.
    (obj as fabric.FabricImage & { data?: Record<string, unknown> }).set({
      data: {
        ...data,
        src: canonicalUrl,
        fitSlotW: slotWidth,
        fitSlotH: slotHeight,
      },
    });
    // Keep serialize() emitting the canonical original even though the
    // live pixel buffer may hold a smaller display variant. When the two
    // match there is nothing to hide — clear any stale override from a
    // previous (variant) load so toObject() goes back to the prototype.
    if (url !== canonicalUrl) {
      installCanonicalSrcOverride(obj, canonicalUrl);
    } else {
      clearCanonicalSrcOverride(obj);
    }

    this.canvas.requestRenderAll();
    this.bus.emit('canvas:modified');
  }

  /**
   * Re-fit an already-loaded image to the operator's Fit (cover/contain/
   * fill) + Radius, in place, WITHOUT changing its design-space slot. The
   * properties panel calls this when the Fit or Radius control changes so
   * the editor canvas updates live and serializes the new `data.objectFit`
   * / `data.borderRadius` — the very fields the player reads. Pass either
   * field to leave the other at its current value.
   *
   * No-op-safe before pixels load: with an empty placeholder image we still
   * persist the chosen fields onto `data` (so the choice round-trips) and
   * the eventual {@link setImageSrc} applies them to the real pixels.
   */
  setImageFit(
    id: string,
    next: { objectFit?: 'cover' | 'contain' | 'fill'; borderRadius?: number },
  ): void {
    const obj = this.layerManager.getObjectById(id);
    if (!obj) {
      throw new Error(`setImageFit: no element with id ${id}`);
    }
    if (!(obj instanceof fabric.FabricImage)) {
      throw new Error(`setImageFit: element ${id} is not an image`);
    }
    const data =
      (obj as fabric.FabricImage & { data?: Record<string, unknown> }).data ??
      {};
    // The fit the live box CURRENTLY reflects (before this change) — needed
    // to read the slot correctly (a contain box is the image rect, not the
    // slot).
    const prevFit: 'cover' | 'contain' | 'fill' =
      data.objectFit === 'cover' ||
      data.objectFit === 'contain' ||
      data.objectFit === 'fill'
        ? data.objectFit
        : 'cover';
    const objectFit = next.objectFit ?? prevFit;
    const borderRadius =
      next.borderRadius ??
      (typeof data.borderRadius === 'number' ? data.borderRadius : 0);

    // Resolve the slot from the box AS IT STANDS (under the previous fit),
    // BEFORE we re-fit. Then apply the new fit against that fixed slot so the
    // operator's drawn box never drifts across toggles.
    const slot = this.resolveImageSlot(obj, prevFit);

    if (slot.width > 0 && slot.height > 0) {
      applyImageFitAndRadius(obj, slot, objectFit, borderRadius);
      obj.setCoords();
    }

    // Persist the contract + the stable slot onto `data` (also covers the
    // unbound-placeholder case where there are no pixels to re-fit yet, so
    // the choice still round-trips and setImageSrc applies it on load).
    (obj as fabric.FabricImage & { data?: Record<string, unknown> }).set({
      data: {
        ...data,
        objectFit,
        borderRadius,
        ...(slot.width > 0 && slot.height > 0
          ? { fitSlotW: slot.width, fitSlotH: slot.height }
          : {}),
      },
    });

    this.canvas.requestRenderAll();
    this.bus.emit('canvas:modified');
  }

  /**
   * The authoritative design-space slot (operator's drawn box) for an image.
   *
   * For `cover`/`fill` the live bounding box (`width × scaleX`, `height ×
   * scaleY`) EQUALS the slot, so we trust it — that way a handle-resize
   * (which mutates scaleX/scaleY) is honoured. For `contain` the live box
   * shrinks to the image rect (smaller than the slot), so it can't be the
   * slot; we fall back to the persisted `data.fitSlotW/H`, and only if that
   * is absent do we use the live box (a contain image that was never given a
   * slot — its box is the best available approximation).
   */
  private resolveImageSlot(
    obj: fabric.FabricImage,
    currentFit: 'cover' | 'contain' | 'fill',
  ): { width: number; height: number } {
    const boxW = (obj.width ?? 0) * (obj.scaleX ?? 1);
    const boxH = (obj.height ?? 0) * (obj.scaleY ?? 1);
    if (currentFit !== 'contain') {
      return { width: boxW, height: boxH };
    }
    const data =
      (obj as fabric.FabricImage & { data?: Record<string, unknown> }).data ??
      {};
    const sw = typeof data.fitSlotW === 'number' ? data.fitSlotW : 0;
    const sh = typeof data.fitSlotH === 'number' ? data.fitSlotH : 0;
    if (sw > 0 && sh > 0) return { width: sw, height: sh };
    return { width: boxW, height: boxH };
  }

  // ---- Media URL cache (Phase 6) ----

  /**
   * Wire a {@link MediaUrlCache} into the engine. The host (apps/web)
   * owns the cache so it can inject an http-aware fetcher; the engine
   * uses the cache to keep canvas-bound media URLs fresh through
   * long editing sessions.
   *
   * The host MUST configure the cache's `onRefresh` to call
   * {@link applyMediaUrlRefresh} so URL rebinds reach the canvas.
   */
  attachMediaUrlCache(cache: MediaUrlCache): void {
    this.mediaUrlCache = cache;
  }

  /**
   * Hydrate an Image element with media from the asset library and
   * register a binding with the URL cache. The binding's
   * {@link MediaUrlCache} schedules a refresh shortly before the
   * signed URL expires so the canvas survives idle sessions longer
   * than the 1 h TTL.
   *
   * Falls back to {@link setImageSrc} with the caller-supplied URL
   * when no cache is attached, when the cache fetch fails, or when
   * mediaId is null (manual URL entry). In all cases the image still
   * loads — only the expiry-driven refresh is skipped.
   *
   * Preview-tier program W3: `optimizedVariants` (from the picked
   * `MediaAsset`) lets this load a right-sized display variant into the
   * canvas pixel buffer instead of the full-resolution original —
   * `fallbackUrl` stays the CANONICAL url that ends up in `data.src` and
   * survives `serialize()` (see {@link setImageSrc}'s `canonicalUrl`
   * param). The cache's own freshly-signed `optimizedVariants` (when a
   * cache is attached and the acquire succeeds) takes priority over the
   * caller-supplied manifest since it is guaranteed unexpired.
   */
  async setImageSrcFromMedia(
    id: string,
    mediaId: string,
    fallbackUrl: string,
    optimizedVariants?: OptimizedImageVariants | null,
  ): Promise<void> {
    const obj = this.layerManager.getObjectById(id);
    if (!obj) {
      throw new Error(`setImageSrcFromMedia: no element with id ${id}`);
    }
    this.releaseElementMediaBinding(obj);

    const canonicalUrl = fallbackUrl;
    let variants = optimizedVariants ?? null;
    if (this.mediaUrlCache) {
      try {
        const result = await this.mediaUrlCache.acquire(mediaId);
        // `result.url` (freshly signed) is still the canonical original —
        // only the persisted mediaId binding + its variants manifest come
        // from the cache; the URL that ends up in `data.src`/serialize()
        // is always this fresher original, not `fallbackUrl`.
        variants = result.optimizedVariants ?? variants;
        this.boundMediaIds.add(mediaId);
        await this.loadDisplayTierImage(obj, id, result.url, variants);
        this.mergeElementData(obj, { mediaId });
        return;
      } catch {
        // Acquire failed — render the fallback URL and skip the
        // binding. The next pick or a future `acquireMediaBindings`
        // sweep gets another chance to register.
      }
    }

    await this.loadDisplayTierImage(obj, id, canonicalUrl, variants);

    // Persist the mediaId alongside the URL so a serialize/deserialize
    // cycle preserves the binding. Done after setImageSrc because that
    // method also writes data.src.
    this.mergeElementData(obj, { mediaId });
  }

  /**
   * Shared by {@link setImageSrcFromMedia} and {@link applyMediaUrlRefresh}
   * — picks a display-tier variant sized to `obj`'s CURRENT design-space
   * box (read BEFORE the load, matching {@link setImageSrc}'s own
   * snapshot) and loads it via {@link setImageSrc}, keeping `canonicalUrl`
   * as the persisted/serialized source of truth. Falls back to loading
   * `canonicalUrl` directly when no variant is available or sufficient.
   */
  private async loadDisplayTierImage(
    obj: FabricObject,
    id: string,
    canonicalUrl: string,
    optimizedVariants: OptimizedImageVariants | null,
  ): Promise<void> {
    const boxWidth = (obj.width ?? 0) * (obj.scaleX ?? 1);
    const targetWidth = displayTargetWidthPx(boxWidth);
    const loadUrl =
      pickDisplayVariantUrl(optimizedVariants, targetWidth) ?? canonicalUrl;
    await this.setImageSrc(id, loadUrl, canonicalUrl);
  }

  /**
   * Register a media-asset binding on a non-image element (video, html,
   * iframe-style). Writes `data.src = url, data.mediaId = mediaId` and
   * acquires a URL-cache refcount so the next refresh patches
   * `data.src` with a fresh signed URL. Surrounding renderers read
   * `data.src` on their next paint, so the rebind is transparent.
   *
   * For images use {@link setImageSrcFromMedia} — that method also
   * loads the URL into the FabricImage's pixel buffer.
   */
  async bindMediaToElement(
    id: string,
    mediaId: string,
    fallbackUrl: string,
  ): Promise<void> {
    const obj = this.layerManager.getObjectById(id);
    if (!obj) {
      throw new Error(`bindMediaToElement: no element with id ${id}`);
    }
    this.releaseElementMediaBinding(obj);

    let url = fallbackUrl;
    if (this.mediaUrlCache) {
      try {
        const result = await this.mediaUrlCache.acquire(mediaId);
        url = result.url;
        this.boundMediaIds.add(mediaId);
      } catch {
        // Acquire failed — fall through with fallback URL.
      }
    }

    const data =
      (obj as fabric.Object & { data?: Record<string, unknown> }).data ?? {};
    (obj as fabric.Object & { data?: Record<string, unknown> }).set({
      data: { ...data, src: url, mediaId },
    });
    this.canvas.requestRenderAll();
    this.bus.emit('canvas:modified');
  }

  /**
   * Flag a "video" element as an external embed (YouTube / Vimeo / webpage).
   * The renderer routes an element whose `data.videoConfig.isEmbed === true`
   * to a sandboxed iframe (via `renderEmbedToDOM`) instead of a `<video>`.
   *
   * Writes the embed flag + URL into BOTH conventions the codebase uses:
   *   - `data.videoConfig.{isEmbed,embedUrl,src}` — what the renderer reads;
   *   - `data.{src,embedUrl,isEmbed,mediaId}` — what the properties form reads
   *     and what a serialize/deserialize round-trip carries.
   *
   * `mediaId` (optional) links the element to a saved EMBED MediaAsset so a
   * later edit to that asset's URL can propagate; pass `null` for an inline
   * URL with no library backing.
   */
  markElementAsEmbed(id: string, embedUrl: string, mediaId: string | null): void {
    const obj = this.layerManager.getObjectById(id);
    if (!obj) {
      throw new Error(`markElementAsEmbed: no element with id ${id}`);
    }
    const data =
      (obj as fabric.Object & { data?: Record<string, unknown> }).data ?? {};
    const prevConfig =
      (data.videoConfig as Record<string, unknown> | undefined) ?? {};
    (obj as fabric.Object & { data?: Record<string, unknown> }).set({
      data: {
        ...data,
        src: embedUrl,
        embedUrl,
        isEmbed: true,
        ...(mediaId ? { mediaId } : {}),
        videoConfig: {
          ...prevConfig,
          src: embedUrl,
          embedUrl,
          isEmbed: true,
        },
      },
    });
    this.canvas.requestRenderAll();
    this.bus.emit('canvas:modified');
  }

  /**
   * Walk the canvas and acquire URL-cache bindings for every element
   * whose `data.mediaId` is set. Called by the host after
   * {@link deserialize} so a freshly loaded design picks up refresh
   * scheduling without re-routing each element through
   * {@link setImageSrcFromMedia}.
   *
   * No-op when no cache is attached. Errors are logged via the
   * cache's `onError` handler; the canvas keeps rendering whatever
   * URL the design payload carried.
   */
  acquireMediaBindings(): void {
    if (!this.mediaUrlCache) return;
    const cache = this.mediaUrlCache;
    for (const obj of this.canvas.getObjects()) {
      const data = (obj as fabric.Object & { data?: Record<string, unknown> })
        .data;
      const mediaId = data?.mediaId;
      if (typeof mediaId !== 'string' || mediaId.length === 0) continue;
      this.boundMediaIds.add(mediaId);
      void cache.acquire(mediaId);
    }
  }

  /**
   * Rebind every canvas element whose `data.mediaId` matches the
   * incoming `mediaId` to the freshly-issued URL. Called by the host
   * from the cache's `onRefresh` callback.
   *
   * For `FabricImage` we go through `setSrc` so the pixel buffer is
   * actually swapped; for other element types (video / html / qr) we
   * patch `data.src` and let the surrounding renderer pick it up on
   * its next paint. Selection chrome is preserved because we don't
   * recreate the object.
   */
  applyMediaUrlRefresh(mediaId: string, result: SignedMediaUrlResult): void {
    if (this.disposed) return;
    const url = result.url;
    let modified = false;
    for (const obj of this.canvas.getObjects()) {
      const data = (obj as fabric.Object & { data?: Record<string, unknown> })
        .data;
      if (!data || data.mediaId !== mediaId) continue;
      if (obj instanceof fabric.FabricImage) {
        // Preview-tier program W3 — re-pick a display variant sized to the
        // element's CURRENT box rather than reloading the full original.
        // Without this every ~55 min TTL rotation would silently swap the
        // canvas pixel buffer back to full resolution, undoing the memory
        // savings for any editing session that outlives one refresh cycle.
        const boxWidth = (obj.width ?? 0) * (obj.scaleX ?? 1);
        const targetWidth = displayTargetWidthPx(boxWidth);
        const loadUrl =
          pickDisplayVariantUrl(result.optimizedVariants ?? null, targetWidth) ??
          url;
        void obj.setSrc(loadUrl).then(() => {
          if (this.disposed) return;
          const nextData =
            (obj as fabric.FabricImage & { data?: Record<string, unknown> })
              .data ?? {};
          (obj as fabric.FabricImage & { data?: Record<string, unknown> }).set({
            data: { ...nextData, src: url },
          });
          // Keep the same canonical-src invariant setImageSrc/
          // setImageSrcFromMedia maintain: serialize() must always emit
          // the true original, never the variant this refresh loaded.
          if (loadUrl !== url) {
            installCanonicalSrcOverride(obj, url);
          } else {
            clearCanonicalSrcOverride(obj);
          }
          this.canvas.requestRenderAll();
        });
      } else {
        (obj as fabric.Object & { data?: Record<string, unknown> }).set({
          data: { ...data, src: url },
        });
      }
      modified = true;
    }
    if (modified) {
      this.canvas.requestRenderAll();
      // Deliberately NOT emitting 'canvas:modified' here — the URL
      // refresh is a transparent rotation of the same underlying
      // asset, not a user edit. Emitting it would flip the design's
      // dirty flag and prompt an autosave that has nothing new to
      // persist.
    }
  }

  /**
   * Drop one refcount on whatever media binding the fabric object
   * holds, if any. Safe to call on objects that never had a binding.
   */
  private releaseElementMediaBinding(obj: fabric.Object): void {
    if (!this.mediaUrlCache) return;
    const data = (obj as fabric.Object & { data?: Record<string, unknown> })
      .data;
    const mediaId = data?.mediaId;
    if (typeof mediaId !== 'string' || mediaId.length === 0) return;
    this.mediaUrlCache.release(mediaId);
    // boundMediaIds is a coarse "this engine has touched mediaId X"
    // set, not a refcount — we only delete it when nothing on the
    // canvas references the id anymore.
    if (!this.canvasHoldsMediaId(mediaId)) {
      this.boundMediaIds.delete(mediaId);
    }
  }

  private canvasHoldsMediaId(mediaId: string): boolean {
    for (const obj of this.canvas.getObjects()) {
      const data = (obj as fabric.Object & { data?: Record<string, unknown> })
        .data;
      if (data?.mediaId === mediaId) return true;
    }
    return false;
  }

  // ---- Layer operations ----

  bringToFront(id: string): void {
    this.layerManager.bringToFront(id);
  }

  sendToBack(id: string): void {
    this.layerManager.sendToBack(id);
  }

  bringForward(id: string): void {
    this.layerManager.bringForward(id);
  }

  sendBackward(id: string): void {
    this.layerManager.sendBackward(id);
  }

  setLayerVisibility(id: string, visible: boolean): void {
    this.layerManager.setVisibility(id, visible);
  }

  setLayerLock(id: string, locked: boolean): void {
    this.layerManager.setLock(id, locked);
  }

  setLayerName(id: string, name: string): void {
    this.layerManager.setName(id, name);
  }

  getLayerTree(): LayerNode[] {
    return this.layerManager.getLayerTree();
  }

  reorderLayers(orderedIdsTopFirst: string[]): void {
    this.layerManager.reorder(orderedIdsTopFirst);
  }

  // ---- Group operations ----

  /**
   * Wrap the current multi-selection in a real `fabric.Group`. The
   * group is a normal managed element (it carries `data` via
   * {@link attachElementData}) so it round-trips through
   * serialize/deserialize and the player renders it recursively from
   * its nested children. Children keep their own `data`, untouched.
   * Throws if fewer than two elements are selected.
   */
  groupSelected(): string {
    const objects = this.canvas.getActiveObjects();
    if (objects.length < 2) {
      throw new Error('Select at least two elements to group');
    }
    this.canvas.discardActiveObject();
    this.canvas.remove(...objects);
    // Fabric v6 contract: the Group *constructor* enters children with
    // removeParentTransform=false (it assumes they are already in the
    // group's local plane). Feeding it canvas-space objects stores the
    // wrong local coords — it only looks right until you ungroup, when
    // _exitGroup re-applies the group transform and the elements fly
    // off. The supported world-preserving path is an empty group on
    // the canvas followed by group.add(), which enters each object
    // with removeParentTransform=true and converts canvas→local.
    const group = new fabric.Group();
    this.canvas.add(group);
    group.add(...objects);
    attachElementData(group, {
      name: 'Group',
      elementType: ElementType.GROUP,
    });
    this.canvas.setActiveObject(group);
    this.canvas.requestRenderAll();
    this.bus.emit('layers:changed');
    this.bus.emit('canvas:modified');
    return mustReadElementData(group).id;
  }

  /**
   * Dissolve the selected group, returning its children to the canvas
   * at the exact position / rotation / scale they appear on screen.
   * The group transform is baked into each child via matrix decompose
   * so nothing visually shifts. Children retain their `data`; the
   * group's own element row disappears.
   */
  ungroupSelected(): void {
    const active = this.canvas.getActiveObject();
    if (!active || active.type !== 'group') {
      throw new Error('Select a group to ungroup');
    }
    const group = active as fabric.Group;
    this.canvas.discardActiveObject();
    // Fabric's removeAll() -> _exitGroup() bakes the group's transform
    // into every child (because removeParentTransform is falsy), so
    // each child keeps its exact on-canvas position / rotation / scale.
    // Doing that math ourselves as well double-applies the transform
    // and scatters the elements — let Fabric own it.
    // removeAll() -> _exitGroup() bakes the group transform into each
    // child, so they come back already in canvas (world) coordinates.
    const children = group.removeAll();
    this.canvas.remove(group);
    for (const child of children) {
      this.canvas.add(child);
    }
    // Deliberately do NOT wrap the freed children in a new
    // ActiveSelection here: ActiveSelection.groupInit re-expresses
    // child left/top into selection-local space, which would corrupt
    // the just-restored world coordinates the engine reads back. Leave
    // them deselected; the user can re-select normally.
    this.canvas.discardActiveObject();
    this.canvas.requestRenderAll();
    this.bus.emit('layers:changed');
    this.bus.emit('canvas:modified');
  }

  // ---- History ----

  async undo(): Promise<void> {
    await this.historyManager.undo();
    // loadFromJSON reset the canvas dimensions and dropped the guide;
    // restore the pasteboard viewport.
    this.applyViewport();
  }

  async redo(): Promise<void> {
    await this.historyManager.redo();
    this.applyViewport();
  }

  canUndo(): boolean {
    return this.historyManager.canUndo();
  }

  canRedo(): boolean {
    return this.historyManager.canRedo();
  }

  flushHistory(): void {
    this.historyManager.flush();
  }

  // ---- Canvas ----

  setCanvasSize(width: number, height: number): void {
    if (width <= 0 || height <= 0) {
      throw new Error('setCanvasSize: width and height must be > 0');
    }
    this.width = width;
    this.height = height;
    this.applyViewport();
    this.canvas.requestRenderAll();
    this.bus.emit('canvas:modified');
  }

  getCanvasSize(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  /**
   * Pixel offset of design-space (0,0) inside the (pasteboard-padded)
   * canvas element. Editor consumers (rulers, the widget-label overlay,
   * drop-coordinate mapping, focus) add this so the artboard origin is
   * defined in exactly one place.
   */
  /**
   * CSS-pixel size of the visible Fabric `<canvas>` DOM element. Equal
   * to whatever the host last passed to {@link setViewportSize}, or the
   * canvas's intrinsic size if it has never been called.
   */
  getViewportSize(): { width: number; height: number } {
    return { width: this.viewportWidthPx, height: this.viewportHeightPx };
  }

  /**
   * Tell the engine how big the visible canvas surface is in CSS pixels.
   * The host (CanvasViewport) drives this from its scroll container's
   * `clientWidth`/`clientHeight` via a ResizeObserver. The Fabric canvas
   * DOM element is resized accordingly; pan/zoom math stays in CSS px.
   *
   * Decoupled from the design's intrinsic dimensions on purpose: at any
   * zoom the canvas surface stays viewport-sized (so we never hit the
   * browser's ~16384px per-side canvas limit at deep zoom), and Fabric's
   * `skipOffscreen=true` default culls out-of-view elements for free.
   */
  setViewportSize(widthPx: number, heightPx: number): void {
    if (this.disposed) return;
    const w = Math.max(1, Math.round(widthPx));
    const h = Math.max(1, Math.round(heightPx));
    if (w === this.viewportWidthPx && h === this.viewportHeightPx) return;
    this.viewportWidthPx = w;
    this.viewportHeightPx = h;
    this.canvas.setDimensions({ width: w, height: h });
    this.applyViewport();
    this.bus.emit('viewport:changed', { width: w, height: h });
  }

  /**
   * Current pan in CSS pixels (the `tx`, `ty` components of the
   * Fabric viewportTransform). Pan + zoom together project design
   * coords to screen coords via the formulas in {@link designToScreen}.
   */
  getPan(): { x: number; y: number } {
    return { x: this.panX, y: this.panY };
  }

  /**
   * Translate the viewport so the design point currently at the given
   * screen position stays put (no zoom change). Emits `pan:changed`.
   */
  setPan(panX: number, panY: number): void {
    if (this.disposed) return;
    if (
      !Number.isFinite(panX) ||
      !Number.isFinite(panY) ||
      (panX === this.panX && panY === this.panY)
    ) {
      return;
    }
    this.panX = panX;
    this.panY = panY;
    this.applyViewport();
    this.bus.emit('pan:changed', { x: panX, y: panY });
  }

  /** Convenience: relative pan in CSS pixels. */
  panBy(dx: number, dy: number): void {
    this.setPan(this.panX + dx, this.panY + dy);
  }

  /**
   * Set zoom while keeping the design point currently under
   * (anchorScreenX, anchorScreenY) pinned to that screen position.
   * This is the canonical wheel-zoom + Focus primitive — every other
   * zoom call site should funnel through here.
   *
   * Math (CSS pixels throughout, no DPR needed — Fabric's
   * viewportTransform tx/ty are in CSS px and it scales the backing
   * store by devicePixelRatio internally):
   *   dx = (ax - panX) / zoom
   *   dy = (ay - panY) / zoom
   *   panX' = ax - dx * z'
   *   panY' = ay - dy * z'
   */
  zoomAt(z: number, anchorScreenX: number, anchorScreenY: number): void {
    if (this.disposed) return;
    if (!Number.isFinite(z) || z <= 0) {
      throw new Error('zoomAt: z must be > 0');
    }
    const dx = (anchorScreenX - this.panX) / this.zoom;
    const dy = (anchorScreenY - this.panY) / this.zoom;
    const nextPanX = anchorScreenX - dx * z;
    const nextPanY = anchorScreenY - dy * z;
    const zoomChanged = z !== this.zoom;
    const panChanged = nextPanX !== this.panX || nextPanY !== this.panY;
    this.zoom = z;
    this.panX = nextPanX;
    this.panY = nextPanY;
    this.applyViewport();
    if (zoomChanged) this.bus.emit('zoom:changed', z);
    if (panChanged) this.bus.emit('pan:changed', { x: nextPanX, y: nextPanY });
  }

  /** Project a design-space point to its current screen position. */
  designToScreen(dx: number, dy: number): { x: number; y: number } {
    return { x: dx * this.zoom + this.panX, y: dy * this.zoom + this.panY };
  }

  /** Inverse of {@link designToScreen}. */
  screenToDesign(sx: number, sy: number): { x: number; y: number } {
    return { x: (sx - this.panX) / this.zoom, y: (sy - this.panY) / this.zoom };
  }

  /**
   * Pan so the given design point lands at the given screen position
   * at the current zoom. Used by the Focus tween (per-frame) and by
   * the once-on-load "center the artboard" effect.
   */
  panToDesignPoint(
    designX: number,
    designY: number,
    screenX: number,
    screenY: number,
  ): void {
    this.setPan(screenX - designX * this.zoom, screenY - designY * this.zoom);
  }

  /**
   * Pure helper: compute the `{ zoom, panX, panY }` that fits a design-
   * coord rectangle inside a given screen-size box with `padding` (a
   * 0..1 fraction of the tighter axis kept blank). No side effects.
   *
   * Used by Focus and "Zoom to fit" to compute targets; the caller is
   * free to apply them instantly or tween into them.
   */
  fitBounds(
    bounds: { x: number; y: number; width: number; height: number },
    viewport: { width: number; height: number },
    padding = 0.15,
  ): { zoom: number; panX: number; panY: number } {
    const bw = Math.max(1, bounds.width);
    const bh = Math.max(1, bounds.height);
    const scaleX = viewport.width / bw;
    const scaleY = viewport.height / bh;
    const fit = Math.min(scaleX, scaleY) * (1 - padding);
    const zoom = Number.isFinite(fit) && fit > 0 ? fit : 1;
    const cx = bounds.x + bw / 2;
    const cy = bounds.y + bh / 2;
    const panX = viewport.width / 2 - cx * zoom;
    const panY = viewport.height / 2 - cy * zoom;
    return { zoom, panX, panY };
  }

  /**
   * The pannable world in design coordinates: union of the artboard
   * (0,0)-(W,H) with every element's tight bbox, expanded by
   * the clamped pasteboard margin. The host uses this to size the ghost
   * spacer that gives the scroll container its scrollable extent.
   */
  getDesignWorldBounds(): {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  } {
    let minX = 0;
    let minY = 0;
    let maxX = this.width;
    let maxY = this.height;
    if (!this.disposed) {
      for (const obj of this.canvas.getObjects()) {
        if (obj === this.artboardGuide || obj === this.pasteboardBackdrop) {
          continue;
        }
        const pts = obj.getCoords();
        for (const p of pts) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
      }
    }
    // Modest clamped margin (~15% of the smaller axis) so the breathing
    // room scales gently with small/large artboards but never balloons
    // into the multi-thousand-px void the old `max(W,H)` term produced.
    const margin = Math.min(
      PASTEBOARD_MARGIN_MAX,
      Math.max(
        PASTEBOARD_MARGIN_MIN,
        Math.round(Math.min(this.width, this.height) * 0.15),
      ),
    );
    return {
      minX: minX - margin,
      minY: minY - margin,
      maxX: maxX + margin,
      maxY: maxY + margin,
    };
  }

  /**
   * Apply the current zoom + pan to Fabric's viewportTransform and keep
   * the artboard chrome (page rect + drop shadow) in sync. Re-entrancy
   * guarded so a setZoom inside an event handler can't loop. Touches
   * editor view-state only — never serialized data.
   *
   * The Fabric canvas DOM element is NOT resized here: it stays at the
   * size last set by {@link setViewportSize}. The viewportTransform
   * pans + scales an effectively-infinite design world into that
   * fixed-size window, and Fabric's default `skipOffscreen=true` keeps
   * rendering O(visible elements) regardless of total element count.
   */
  private applyViewport(): void {
    if (this.applyingViewport || this.disposed) return;
    this.applyingViewport = true;
    try {
      this.canvas.setViewportTransform([
        this.zoom,
        0,
        0,
        this.zoom,
        this.panX,
        this.panY,
      ]);
      this.ensureArtboardChrome();
      this.canvas.requestRenderAll();
    } finally {
      this.applyingViewport = false;
    }
  }

  /**
   * Editor chrome: the artboard "page" (the design's own background)
   * drawn as a fabric rect at (0,0)-(W,H). The page FRAME (border +
   * lift shadow) is rendered in the DOM by CanvasMount's CanvasFrame so
   * it honours the semantic-token theme; this rect only paints the
   * design background so the page surface reads above the pasteboard.
   * Recreated lazily because loadFromJSON wipes it. The pasteboard
   * backdrop is no longer a fabric object — the host container provides
   * a CSS background, which doesn't need to be resized on every zoom/pan
   * and works correctly even when the user pans far beyond what would
   * have been a finite fabric rect.
   */
  private ensureArtboardChrome(): void {
    // Drop any legacy pasteboardBackdrop fabric object left behind by
    // a deserialize from an older session — its filled rect would now
    // cover the whole visible viewport and hide everything.
    if (
      this.pasteboardBackdrop !== null &&
      this.canvas.getObjects().includes(this.pasteboardBackdrop)
    ) {
      this.canvas.remove(this.pasteboardBackdrop);
    }
    this.pasteboardBackdrop = null;
    const onCanvas =
      this.artboardGuide !== null &&
      this.canvas.getObjects().includes(this.artboardGuide);
    if (!onCanvas) {
      // The page FRAME (border + lift shadow) now lives in the DOM —
      // CanvasMount's CanvasFrame draws a sized wrapper with the same
      // `shadow-2xl ring-1 ring-border` chrome the composition canvas
      // uses, so it tracks the theme via semantic tokens and never
      // serializes. This fabric rect only paints the design's own
      // background so the "page" surface reads on top of the pasteboard;
      // it stays excludeFromExport so the player is untouched.
      this.artboardGuide = new fabric.Rect({
        selectable: false,
        evented: false,
        hoverCursor: 'default',
        excludeFromExport: true,
        objectCaching: false,
      });
      (
        this.artboardGuide as fabric.Rect & { data?: Record<string, unknown> }
      ).set({ data: { __pasteboardChrome: true } });
      this.canvas.add(this.artboardGuide);
    }
    const guide = this.artboardGuide;
    if (guide) {
      guide.set({
        left: 0,
        top: 0,
        width: this.width,
        height: this.height,
        scaleX: 1,
        scaleY: 1,
        // The page shows the design's own background; canvas
        // backgroundColor stays the source of truth for serialization.
        fill: this.getBackgroundColor(),
      });
      guide.setCoords();
      // Stack: page (bottom) → design elements above. The pasteboard
      // backdrop is now a CSS background on the host container.
      this.canvas.sendObjectToBack(guide);
    }
  }

  /**
   * Set zoom around the viewport center (the default anchor). Most
   * call sites that already know an anchor screen point should call
   * {@link zoomAt} directly. Programmatic setZoom (e.g. from a store
   * effect after rehydration) lands here with a sensible default.
   */
  setZoom(level: number): void {
    if (!Number.isFinite(level) || level <= 0) {
      throw new Error('setZoom: level must be > 0');
    }
    if (level === this.zoom) return;
    this.zoomAt(level, this.viewportWidthPx / 2, this.viewportHeightPx / 2);
  }

  getZoom(): number {
    return this.zoom;
  }

  /**
   * Fit the artboard inside the given screen-pixel viewport (or the
   * cached viewport size) and center it. Touches both zoom and pan.
   */
  zoomToFit(viewport?: { width: number; height: number }): void {
    const vp = viewport ?? {
      width: this.viewportWidthPx,
      height: this.viewportHeightPx,
    };
    if (vp.width <= 0 || vp.height <= 0) return;
    const fit = this.fitBounds(
      { x: 0, y: 0, width: this.width, height: this.height },
      vp,
      0,
    );
    const zoomChanged = fit.zoom !== this.zoom;
    const panChanged = fit.panX !== this.panX || fit.panY !== this.panY;
    this.zoom = fit.zoom;
    this.panX = fit.panX;
    this.panY = fit.panY;
    this.applyViewport();
    if (zoomChanged) this.bus.emit('zoom:changed', fit.zoom);
    if (panChanged) this.bus.emit('pan:changed', { x: fit.panX, y: fit.panY });
  }

  setBackgroundColor(color: string): void {
    this.canvas.backgroundColor = color;
    // Keep the visible artboard page in sync with the design bg
    // (canvas.backgroundColor remains the serialization source).
    this.artboardGuide?.set({ fill: color });
    this.canvas.requestRenderAll();
    this.bus.emit('canvas:modified');
  }

  getBackgroundColor(): string {
    return typeof this.canvas.backgroundColor === 'string'
      ? this.canvas.backgroundColor
      : DEFAULT_BACKGROUND_COLOR;
  }

  // Grid / snap / rulers are editor view-state, not design data, so
  // they emit 'grid:changed' (the store mirrors it) rather than
  // 'canvas:modified' — toggling them must not dirty the design or
  // trigger autosave.
  toggleGrid(show: boolean): void {
    this.gridManager.setShowGrid(show);
    this.bus.emit('grid:changed');
  }

  // Grid quantiser (View ▸ Snap-to-grid). Distinct from smart snapping
  // below — keeping them separate stops the grid from re-quantising a
  // clean sibling-aligned position on the same `object:moving` event.
  toggleSnapping(enabled: boolean): void {
    this.gridManager.setSnapEnabled(enabled);
    this.bus.emit('grid:changed');
  }

  // Smart alignment guides (toolbar magnet) — snap to sibling + page
  // edges/centre. This is the "hard snap" parity with the Composition
  // editor; the actual snap maths + guide rendering live in the web
  // `useAlignmentGuides` hook, gated on this flag.
  toggleSmartSnap(enabled: boolean): void {
    this.gridManager.setSmartSnapEnabled(enabled);
    this.bus.emit('grid:changed');
  }

  toggleRulers(show: boolean): void {
    this.gridManager.setRulersVisible(show);
    this.bus.emit('grid:changed');
  }

  getGridState(): {
    showGrid: boolean;
    snapEnabled: boolean;
    smartSnapEnabled: boolean;
    rulersVisible: boolean;
    gridSize: number;
  } {
    return {
      showGrid: this.gridManager.isGridVisible(),
      snapEnabled: this.gridManager.isSnapEnabled(),
      smartSnapEnabled: this.gridManager.isSmartSnapEnabled(),
      rulersVisible: this.gridManager.areRulersVisible(),
      gridSize: this.gridManager.getGridSize(),
    };
  }

  // ---- Alignment ----

  alignSelected(alignment: Alignment): void {
    this.selectionManager.align(alignment);
  }

  distributeSelected(axis: DistributeAxis): void {
    this.selectionManager.distribute(axis);
  }

  // ---- Animations ----

  /**
   * Assign (or clear) an animation spec for one element in one category.
   * See `AnimationManager.setElementAnimation` for semantics.
   *
   * Session 6.4 Track C: every animation mutation that goes through
   * this path schedules a `HistoryManager.scheduleCapture()` so the
   * spec change participates in Ctrl+Z / Ctrl+Shift+Z. Animation state
   * round-trips through the `captureExtra`/`restoreExtra` hooks wired
   * in the constructor — no extra wiring required at the snapshot level.
   *
   * For drag-granularity flows (KeyframeHandle dragging a keyframe time),
   * use `setElementCustomAnimationSilent` during the drag and call
   * `pushAnimationHistory` on mouseup so the drag produces ONE entry
   * instead of dozens.
   */
  setElementAnimation(
    elementId: string,
    category: AnimationCategory,
    spec: AnimationSpec | null,
  ): void {
    this.animationManager.setElementAnimation(elementId, category, spec);
    this.historyManager.scheduleCapture();
  }

  /**
   * Cascade the SAME entrance/exit spec across several elements: element `i`
   * (in the given order) gets `delayMs = baseSpec.delayMs + i * stepMs`, so
   * the elements animate in/out one after another — a "stagger" / sequence
   * reveal. All N writes coalesce into a SINGLE history entry (one
   * `scheduleCapture` after the loop, like the silent-edit + push-once
   * keyframe-drag path). A no-op for EMPHASIS (which loops — a stagger has no
   * meaning there) and for an empty `ids`.
   */
  setStaggeredAnimation(
    ids: readonly string[],
    category: AnimationCategory,
    baseSpec: AnimationSpec,
    stepMs: number,
  ): void {
    if (category === AnimationCategory.EMPHASIS || ids.length === 0) return;
    const step = Math.max(0, stepMs);
    const baseDelay = Math.max(0, baseSpec.delayMs);
    ids.forEach((id, i) => {
      const spec: AnimationSpec = { ...baseSpec, delayMs: baseDelay + i * step };
      this.animationManager.setElementAnimation(id, category, spec);
    });
    this.historyManager.scheduleCapture();
  }

  /**
   * Replace the whole emphasis array for an element. Participates in
   * history via `HistoryManager.scheduleCapture` — see
   * `setElementAnimation` for the Track C history rationale.
   */
  setElementEmphasis(elementId: string, specs: AnimationSpec[]): void {
    this.animationManager.setEmphasisArray(elementId, specs);
    this.historyManager.scheduleCapture();
  }

  /**
   * Remove one emphasis entry by index. Participates in history via
   * `HistoryManager.scheduleCapture`.
   */
  removeElementEmphasis(elementId: string, index: number): void {
    this.animationManager.removeEmphasis(elementId, index);
    this.historyManager.scheduleCapture();
  }

  /**
   * Read-only snapshot of the animations attached to one element.
   */
  getElementAnimations(elementId: string): ElementAnimations {
    return this.animationManager.getElementAnimations(elementId);
  }

  /**
   * Full map of every element's animations, in the shape that lands in
   * `DesignData.animations`. Returns a fresh copy each call.
   */
  getDesignAnimations(): DesignAnimations {
    return this.animationManager.getDesignAnimations();
  }

  /**
   * Typed alias for `setElementAnimation` that only accepts custom
   * specs — narrows the call signature at UI call sites that know
   * they're pushing a custom timeline (e.g. the Timeline Panel).
   *
   * Session 6.4 Track C: participates in history. For drag-in-flight
   * mutations, prefer `setElementCustomAnimationSilent` + a trailing
   * `pushAnimationHistory` so the operator sees ONE undoable entry per
   * drag instead of per-frame.
   */
  setElementCustomAnimation(
    elementId: string,
    category: AnimationCategory,
    spec: CustomAnimationSpec,
  ): void {
    this.animationManager.setElementAnimation(elementId, category, spec);
    this.historyManager.scheduleCapture();
  }

  /**
   * Session 6.4 Track C — silent variant of `setElementCustomAnimation`
   * that does NOT schedule a history capture. Intended exclusively for
   * the keyframe-drag flow:
   *
   *   onMouseDown  — capture the current spec as `before`
   *   onMouseMove  — repeatedly call `setElementCustomAnimationSilent`
   *                  with the in-progress spec (no history pollution)
   *   onMouseUp    — call `pushAnimationHistory()` exactly once to
   *                  commit the final state as a single entry
   *
   * Do NOT use this for regular (toolbar / editor) mutations — those
   * should go through `setElementCustomAnimation` so every click is
   * undoable.
   */
  setElementCustomAnimationSilent(
    elementId: string,
    category: AnimationCategory,
    spec: CustomAnimationSpec,
  ): void {
    this.animationManager.setElementAnimation(elementId, category, spec);
  }

  /**
   * Session 6.4 Track C — silent sibling of `setElementEmphasis` for
   * the drag-granularity flow. Replaces the whole emphasis array
   * without scheduling a history capture. Pair with
   * `pushAnimationHistory` on mouseup.
   */
  setElementEmphasisSilent(elementId: string, specs: AnimationSpec[]): void {
    this.animationManager.setEmphasisArray(elementId, specs);
  }

  /**
   * Session 6.4 Track C — force-commit a history entry for an animation
   * mutation that was made silently. Used as the trailing edge of the
   * keyframe-drag flow (see `setElementCustomAnimationSilent`).
   *
   * Internally this calls `HistoryManager.flush()` rather than
   * `scheduleCapture` so the entry lands immediately on mouseup —
   * waiting for the 300 ms debounce would let a follow-up click slip
   * into the same entry and muddy the undo boundary.
   */
  pushAnimationHistory(): void {
    this.historyManager.flush();
  }

  /**
   * Return the `CustomKeyframe[]` for the given (element, category)
   * if the stored spec is custom; otherwise `null`. EMPHASIS returns
   * the keyframes of the first custom spec in the array.
   */
  getKeyframesFor(
    elementId: string,
    category: AnimationCategory,
  ): CustomKeyframe[] | null {
    return this.animationManager.getKeyframesFor(elementId, category);
  }

  // ---- Animation preview (Session 6.4 Track B) ----

  /**
   * Visual-only setter invoked by the Timeline panel's playhead to
   * preview a keyframe interpolation live on the canvas.
   *
   * Semantics:
   *   - Applies `opacity` directly via Fabric's object API — this is
   *     the one property Fabric natively honours on the canvas, so the
   *     preview is visually correct on the designer surface for it.
   *   - Stashes every incoming key (opacity / transform / backgroundColor
   *     / filter / boxShadow) on `object.data.previewStyle` as a sidecar
   *     so DOM-based renderers (player, export pipeline) can read it
   *     without Fabric interfering.
   *   - Does NOT push history, does NOT emit 'canvas:modified', does NOT
   *     trigger autosave. The caller is responsible for pairing every
   *     `previewElementStyle` with a `previewElementStyleReset` before
   *     the preview session ends (e.g. on TimelinePanel unmount).
   *
   * Known limits (documented, not fixed):
   *   - `transform` / `filter` / `boxShadow` / `backgroundColor` are
   *     drawn by DOM players only; on the Fabric designer canvas the
   *     sidecar is invisible. Animation timing is still communicated
   *     via the opacity channel + the playhead overlay, so the UX goal
   *     (seeing *where* the animation is at time T) still works.
   *   - Full multi-channel preview on the Fabric canvas would require
   *     a DOM overlay layer — 6.5 scope.
   */
  previewElementStyle(
    elementId: string,
    style: Partial<{
      opacity: number;
      transform: string;
      backgroundColor: string;
      filter: string;
      boxShadow: string;
    }>,
  ): void {
    if (this.disposed) return;
    const object = this.layerManager.getObjectById(elementId);
    if (!object) return;

    if (style.opacity !== undefined && Number.isFinite(style.opacity)) {
      object.set('opacity', style.opacity);
    }

    // Sidecar for DOM-based renderers. Merge into whatever is already
    // there so a sparse-property update doesn't erase sibling channels
    // from an earlier call at the same playhead time.
    const dataBag = (object as unknown as { data?: Record<string, unknown> })
      .data;
    const existing = dataBag && typeof dataBag === 'object' ? dataBag : {};
    const priorPreview =
      existing.previewStyle &&
      typeof existing.previewStyle === 'object' &&
      existing.previewStyle !== null
        ? (existing.previewStyle as Record<string, unknown>)
        : {};
    const nextPreview: Record<string, unknown> = { ...priorPreview };
    if (style.opacity !== undefined) nextPreview.opacity = style.opacity;
    if (style.transform !== undefined) nextPreview.transform = style.transform;
    if (style.backgroundColor !== undefined) {
      nextPreview.backgroundColor = style.backgroundColor;
    }
    if (style.filter !== undefined) nextPreview.filter = style.filter;
    if (style.boxShadow !== undefined) nextPreview.boxShadow = style.boxShadow;

    (object as unknown as { data?: Record<string, unknown> }).data = {
      ...existing,
      previewStyle: nextPreview,
    };

    this.canvas.requestRenderAll();
  }

  /**
   * Clear any preview styling applied by `previewElementStyle` and
   * restore the object to its stored baseline. Must be called when the
   * Timeline panel unmounts or the preview target changes; otherwise
   * the Fabric object retains the last previewed opacity.
   */
  previewElementStyleReset(elementId: string): void {
    if (this.disposed) return;
    const object = this.layerManager.getObjectById(elementId);
    if (!object) return;

    // Opacity is the one property we actively mutated on the Fabric
    // object — reset it to full. Downstream serialisation doesn't rely
    // on the preview value because we never called `bus.emit('canvas:modified')`.
    object.set('opacity', 1);

    const dataBag = (object as unknown as { data?: Record<string, unknown> })
      .data;
    if (dataBag && typeof dataBag === 'object') {
      const next: Record<string, unknown> = { ...dataBag };
      delete next.previewStyle;
      (object as unknown as { data?: Record<string, unknown> }).data = next;
    }

    this.canvas.requestRenderAll();
  }

  // ---- Animation preview readers (Session 6.5 Track A) ----

  /**
   * Read the unrotated, scale-applied content rect of the element
   * identified by `elementId`. Returned in canvas-local coordinates
   * (matching Fabric's coord system — same units the designer canvas
   * uses internally before zoom is applied).
   *
   * Why unrotated rather than `aCoords` (which Fabric pre-rotates):
   *   The DOM overlay applies CSS `rotate(<deg>deg)` separately to each
   *   tile. We want the box BEFORE rotation; CSS will apply it. If we
   *   used `aCoords` min/max we'd get the axis-aligned bounding box of
   *   an already-rotated rect, which when rotated again by CSS would
   *   double-rotate.
   *
   * Origin convention:
   *   Fabric's default `originX/originY` is `'left'/'top'`, so
   *   `obj.left / obj.top` is the upper-left of the unrotated content
   *   rect. The overlay must therefore use `transform-origin: 0 0`
   *   when applying `rotate()` to match Fabric's rotation pivot.
   *   (Centre-origin rotation would require `transform-origin: 50% 50%`
   *   plus a translated `left/top` — out of scope for 6.5.)
   *
   * @param elementId — the element's stable id (`object.data.id`).
   * @returns bounds, or `null` if the element isn't on the canvas.
   */
  getElementPreviewBounds(elementId: string): ElementPreviewBounds | null {
    if (this.disposed) return null;
    const object = this.layerManager.getObjectById(elementId);
    if (!object) return null;
    const obj = object as unknown as {
      left?: number;
      top?: number;
      width?: number;
      height?: number;
      scaleX?: number;
      scaleY?: number;
      angle?: number;
    };
    const left = obj.left ?? 0;
    const top = obj.top ?? 0;
    const rawWidth = obj.width ?? 0;
    const rawHeight = obj.height ?? 0;
    const scaleX = obj.scaleX ?? 1;
    const scaleY = obj.scaleY ?? 1;
    const rotation = obj.angle ?? 0;
    return {
      left,
      top,
      width: rawWidth * scaleX,
      height: rawHeight * scaleY,
      rotation,
    };
  }

  /**
   * Read the preview-style sidecar last written by
   * `previewElementStyle`. Returns `null` if the element isn't on the
   * canvas, or if no preview has been applied (caller should treat
   * this as "no preview tile needed").
   *
   * @param elementId — the element's stable id (`object.data.id`).
   */
  getElementPreviewStyle(elementId: string): ElementPreviewStyle | null {
    if (this.disposed) return null;
    const object = this.layerManager.getObjectById(elementId);
    if (!object) return null;
    const data = (object as unknown as { data?: { previewStyle?: unknown } })
      .data;
    if (!data || typeof data !== 'object') return null;
    const previewStyle = data.previewStyle;
    if (!previewStyle || typeof previewStyle !== 'object') return null;
    return narrowPreviewStyle(previewStyle as Record<string, unknown>);
  }

  // ---- Serialization ----

  serialize(): DesignData {
    // Fabric's Group.toObject persists `interactive`/`subTargetCheck`.
    // Drill-in toggles those transiently; if they leaked into the saved
    // design a reloaded group would let a single click select children
    // instead of the group. Strip them for the duration of the
    // snapshot, then restore so the user's live isolation is intact.
    const groups = this.canvas
      .getObjects()
      .filter(
        (o) => readElementData(o)?.elementType === ElementType.GROUP,
      ) as fabric.Group[];
    const savedGroups = groups.map((g) => ({
      g,
      interactive: g.interactive,
      subTargetCheck: g.subTargetCheck,
    }));
    for (const { g } of savedGroups) {
      g.set({ interactive: false, subTargetCheck: false });
    }

    // `previewElementStyle` mutates `object.opacity` directly so the
    // Fabric canvas shows the mid-scrub animation state. That live
    // opacity must NOT be persisted: a serialize() that fires during a
    // timeline scrub (autosave) would otherwise bake the transient
    // preview opacity into the saved design. Snapshot every object's
    // opacity and restore it after the snapshot, exactly like the group
    // flags above, so the in-flight preview survives untouched while the
    // saved blob keeps each element's real, authored opacity.
    //
    // The previewed opacity lives on `object.data.previewStyle.opacity`
    // (also stripped at the SerializationManager boundary). When a
    // preview is active we restore from there so the saved value is the
    // authored opacity, not the transient one currently on the object.
    const savedOpacity = this.canvas.getObjects().map((o) => {
      const obj = o as unknown as { opacity?: number };
      const preview = readPreviewOpacity(o);
      // Only override the serialized opacity when a preview sidecar is
      // present AND it matches the live opacity (i.e. the preview is the
      // thing that set it). If they differ, the user changed opacity
      // for real after the preview wrote it — respect the live value.
      const liveOpacity = obj.opacity ?? 1;
      const authoredOpacity =
        preview !== null && preview === liveOpacity ? 1 : liveOpacity;
      return { obj, liveOpacity, authoredOpacity, override: authoredOpacity !== liveOpacity };
    });
    for (const entry of savedOpacity) {
      if (entry.override) entry.obj.opacity = entry.authoredOpacity;
    }

    try {
      return this.serializationManager.serialize(
        this.width,
        this.height,
        this.animationManager.getDesignAnimations(),
      );
    } finally {
      for (const { g, interactive, subTargetCheck } of savedGroups) {
        g.set({ interactive, subTargetCheck });
      }
      for (const entry of savedOpacity) {
        if (entry.override) entry.obj.opacity = entry.liveOpacity;
      }
    }
  }

  async deserialize(data: DesignData): Promise<void> {
    await this.historyManager.withSuspended(async () => {
      // The old group (if any) was wiped by loadFromJSON; drop the
      // stale isolation reference. New groups are hardened below.
      this.isolatedGroup = null;
      await this.serializationManager.deserialize(data);
      for (const obj of this.canvas.getObjects()) {
        this.hardenDeserializedObject(obj);
      }
      this.width = data.width;
      this.height = data.height;
      // Restore per-element animation specs — `data.animations` is
      // optional so pre-Phase-5 designs hydrate as "no animations".
      this.animationManager.loadFromDesignAnimations(data.animations ?? null);
    });
    // deserialize() reset the canvas to the unpadded artboard size and
    // wiped the guide — rebuild the pasteboard viewport.
    this.applyViewport();
    this.historyManager.reset();
    this.bus.emit('canvas:modified');
    this.bus.emit('layers:changed');
  }

  /**
   * Export the canvas as a raster image.
   *
   * `multiplier` scales the output relative to the canvas's native pixel
   * size (1 = native). For an off-screen engine sized to the design's
   * dimensions this captures the FULL artboard, so passing `multiplier`
   * is how callers standardise thumbnails to a fixed long-edge without a
   * second downscale pass. On the live editor canvas (which is sized to
   * the viewport, not the artboard) this still captures only what is
   * visible — full-artboard exports must go through an off-screen render
   * of `serialize()`.
   */
  async exportAsImage(
    format: 'png' | 'jpeg',
    quality = 0.92,
    multiplier = 1,
  ): Promise<Blob> {
    return await this.serializationManager.exportAsImage(
      format,
      quality,
      multiplier,
    );
  }

  exportAsSVG(): string {
    return this.serializationManager.exportAsSVG();
  }

  // ---- Events ----

  on<P = unknown>(event: DesignEngineEvent, handler: EventHandler<P>): void {
    this.bus.on(event, handler);
  }

  off<P = unknown>(event: DesignEngineEvent, handler: EventHandler<P>): void {
    this.bus.off(event, handler);
  }

  /** Test/debug escape hatch — returns the underlying canvas. */
  getCanvas(): fabric.Canvas {
    return this.canvas;
  }

  // ---- Internals ----

  private wireFabricEvents(): void {
    const listen = <E extends string>(
      name: E,
      handler: (e: unknown) => void,
    ): void => {
      this.canvas.on(name as keyof fabric.CanvasEvents, handler as never);
      this.fabricHandlers.push([name, handler]);
    };

    const onModified = (): void => {
      // NOTE: deliberately does NOT call applyViewport(). Recomputing
      // the pasteboard world on every drop re-applied the canvas size
      // + viewportTransform and made the view visibly jump ("shake")
      // when an element was released. The world is generous (a full
      // canvas-dimension margin each side) and recomputed on load /
      // zoom / resize / undo / redo, which is plenty for editing
      // without clipping — a stable view matters more here.
      this.bus.emit('canvas:modified');
      this.historyManager.scheduleCapture();
    };

    const isGuide = (payload: unknown): boolean =>
      (payload as { target?: unknown }).target === this.artboardGuide ||
      (payload as { target?: unknown }).target === this.pasteboardBackdrop;

    listen('object:added', (payload) => {
      // The artboard guide is internal scaffolding — it must not emit
      // engine events, dirty the design, or land in history.
      if (isGuide(payload)) return;
      this.bus.emit('object:added', payload);
      onModified();
    });
    listen('object:removed', (payload) => {
      if (isGuide(payload)) return;
      this.bus.emit('object:removed', payload);
      onModified();
    });
    // Snap-to-grid while dragging. Without this, GridManager's snap
    // math was dead code — toggling Snap did nothing. Snaps the moving
    // object's top-left to the nearest grid line in real time.
    listen('object:moving', (payload) => {
      if (!this.gridManager.isSnapEnabled()) return;
      const target = (payload as { target?: fabric.Object }).target;
      if (!target) return;
      const snapped = this.gridManager.snapPoint({
        x: target.left ?? 0,
        y: target.top ?? 0,
      });
      if (snapped.x === target.left && snapped.y === target.top) return;
      target.set({ left: snapped.x, top: snapped.y });
      target.setCoords();
    });

    // Snap-to-grid while RESIZING. When the operator drags a corner or
    // edge handle with magnet on, snap the dragged edge to the nearest
    // grid line as well. Without this the move-snap above is half a
    // feature — boxes start aligned, then the next resize misaligns
    // them by a sub-grid amount.
    //
    // Fabric scales by mutating scaleX/scaleY (not width/height) and
    // shifts left/top based on which corner the user grabbed. To keep
    // the *visible* dragged edge on a grid line we project the current
    // bounding rect, snap the moving edge to the grid, and adjust
    // scaleX/scaleY + left/top to absorb the delta.
    listen('object:scaling', (payload) => {
      if (!this.gridManager.isSnapEnabled()) return;
      const evt = payload as {
        target?: fabric.Object;
        transform?: { corner?: string };
      };
      const target = evt.target;
      if (!target) return;
      const corner = evt.transform?.corner;
      if (!corner) return;

      const grid = this.gridManager.getGridSize();
      if (!Number.isFinite(grid) || grid <= 0) return;

      const rect = target.getBoundingRect();
      const right = rect.left + rect.width;
      const bottom = rect.top + rect.height;
      const snap = (v: number): number => Math.round(v / grid) * grid;

      // Which edges does this handle move? `corner` is one of
      // tl|tr|bl|br|ml|mr|mt|mb (Fabric's standard handles).
      const movesLeft = corner === 'tl' || corner === 'bl' || corner === 'ml';
      const movesRight = corner === 'tr' || corner === 'br' || corner === 'mr';
      const movesTop = corner === 'tl' || corner === 'tr' || corner === 'mt';
      const movesBottom =
        corner === 'bl' || corner === 'br' || corner === 'mb';

      const targetLeft = movesLeft ? snap(rect.left) : rect.left;
      const targetRight = movesRight ? snap(right) : right;
      const targetTop = movesTop ? snap(rect.top) : rect.top;
      const targetBottom = movesBottom ? snap(bottom) : bottom;

      const newWidth = Math.max(grid, targetRight - targetLeft);
      const newHeight = Math.max(grid, targetBottom - targetTop);

      if (newWidth <= 0 || newHeight <= 0) return;

      // Convert back to scale + position. Fabric's bounding-rect width
      // already includes the current scaleX, so the ratio gives us the
      // new scale factor that lands the edge on the grid.
      const currentSX = target.scaleX ?? 1;
      const currentSY = target.scaleY ?? 1;
      const ratioX = rect.width > 0 ? newWidth / rect.width : 1;
      const ratioY = rect.height > 0 ? newHeight / rect.height : 1;
      const nextSX = currentSX * ratioX;
      const nextSY = currentSY * ratioY;

      // Left/top live at the top-left of the bounding rect; mirror the
      // snap to keep the dragged edge on the grid.
      const dx = targetLeft - rect.left;
      const dy = targetTop - rect.top;

      target.set({
        scaleX: nextSX,
        scaleY: nextSY,
        left: (target.left ?? 0) + dx,
        top: (target.top ?? 0) + dy,
      });
      target.setCoords();
    });

    listen('object:modified', (payload) => {
      // Bake any resize-induced scale on a Textbox into fontSize + width
      // so the Typography "Size" field stays the source of truth. Without
      // this, dragging a corner handle scales the box via scaleX/scaleY
      // and the visible text shrinks/grows while `fontSize` (which the
      // properties panel reads) stays at the original value — the panel
      // and the canvas drift out of sync.
      const evt = payload as { target?: fabric.Object };
      const t = evt.target;
      if (t && t instanceof fabric.Textbox) {
        const sx = t.scaleX ?? 1;
        const sy = t.scaleY ?? 1;
        if (sx !== 1 || sy !== 1) {
          // Width re-flows the text wrap; fontSize re-renders glyphs.
          // Use uniform scale (the larger of the two) so a one-axis
          // drag still feels proportional — Textbox height is owned by
          // fabric (fontSize × line count), so a separate scaleY can't
          // be honoured by changing height alone.
          const uniform = Math.max(sx, sy);
          const baseFontSize =
            (t as fabric.Textbox & { fontSize?: number }).fontSize ?? 16;
          const baseWidth = t.width ?? 0;
          t.set({
            fontSize: baseFontSize * uniform,
            width: baseWidth * sx,
            scaleX: 1,
            scaleY: 1,
          });
          t.setCoords();
          this.canvas.requestRenderAll();
        }
      }
      this.bus.emit('object:modified', payload);
      onModified();
    });

    listen('selection:created', (payload) => {
      this.maybeExitIsolation();
      this.bus.emit('selection:changed', payload);
    });
    listen('selection:updated', (payload) => {
      this.maybeExitIsolation();
      this.bus.emit('selection:changed', payload);
    });
    listen('selection:cleared', (payload) => {
      this.maybeExitIsolation();
      this.bus.emit('selection:changed', payload);
    });
  }

  /**
   * Leave group isolation once the selection moves off the isolated
   * group's children (or clears), so a plain click goes back to
   * selecting whole groups.
   */
  private maybeExitIsolation(): void {
    if (!this.isolatedGroup) return;
    const active = this.canvas.getActiveObject() as
      | (FabricObject & { group?: fabric.Group })
      | null
      | undefined;
    if (!active) {
      this.exitGroupIsolation();
      return;
    }
    let node: (FabricObject & { group?: fabric.Group }) | undefined = active;
    while (node) {
      if (node === this.isolatedGroup) return; // still inside — keep
      node = node.group;
    }
    this.exitGroupIsolation();
  }

  /** For freshly deserialized objects, re-apply engine invariants. */
  private hardenDeserializedObject(obj: FabricObject): void {
    const data = readElementData(obj);
    if (!data) {
      // Non-engine object (should not happen in normal flow); leave alone.
      return;
    }
    obj.set({
      visible: data.layerVisible,
      selectable: !data.layerLocked,
      evented: !data.layerLocked,
    });
    // A loaded group must never start interactive — even if a stale or
    // hand-edited JSON carried it — so a single click selects the
    // whole group until the user explicitly drills in.
    if (data.elementType === ElementType.GROUP) {
      obj.set({ interactive: false, subTargetCheck: false });
    }
    // Re-assert the validated identity/layer fields WITHOUT discarding the
    // rest of the persisted `data` sidecar (src/mediaId/objectFit/
    // borderRadius/fitSlotW/fitSlotH/videoConfig/isEmbed/embedUrl/...).
    // `attachElementData` builds a bare 5-field ElementData literal for a
    // FRESHLY CREATED element — calling it here used to REPLACE `obj.data`
    // wholesale via fabric's plain-assignment `set()`, silently dropping
    // every extra field the persisted JSON carried. That made
    // `acquireMediaBindings()` (called by the host right after deserialize)
    // never find a `mediaId` to bind — every hydrated design silently lost
    // its 55-min TTL refresh scheduling — and it is why the canonical-src
    // divergence check below needs `data.src` to still be there.
    const raw =
      (obj as FabricObject & { data?: Record<string, unknown> }).data ?? {};
    (obj as FabricObject & { data?: Record<string, unknown> }).set({
      data: {
        ...raw,
        id: data.id,
        layerName: data.layerName,
        layerVisible: data.layerVisible,
        layerLocked: data.layerLocked,
        elementType: data.elementType,
      },
    });

    // Preview-tier program W3b — initial hydration. A caller may have
    // substituted a display-tier variant onto the top-level loadable `src`
    // (the one `canvas.loadFromJSON` actually fetched into the pixel
    // buffer) while keeping `data.src` as the canonical original — see
    // `apps/web`'s `refreshCanvasMediaUrls`, which runs before
    // `deserialize()` and picks a variant via the same
    // `displayTargetWidthPx`/`pickDisplayVariantUrl` mechanism
    // `setImageSrcFromMedia`/`applyMediaUrlRefresh` already use mid-session.
    // Detect that divergence here and install the SAME canonical-src
    // override those methods use, so `serialize()` after hydration still
    // emits the true original — never a ~1h-TTL, lossy-compressed variant —
    // regardless of which caller produced the divergence.
    if (obj instanceof fabric.FabricImage) {
      const canonicalSrc = raw.src;
      if (typeof canonicalSrc === 'string' && canonicalSrc.length > 0) {
        if (obj.getSrc() !== canonicalSrc) {
          installCanonicalSrcOverride(obj, canonicalSrc);
        } else {
          clearCanonicalSrcOverride(obj);
        }
      }
    }
  }

  /**
   * Map a serialized fabric object back to a complete ElementConfig.
   *
   * Every branch reconstructs the FULL set of type-specific properties
   * — not just geometry — so a duplicate is a faithful copy. The
   * geometry below accounts for fabric's `scaleX/scaleY`: an image
   * stores its intrinsic pixel size in `width/height` and carries the
   * rendered size in the scale factors, so the design-space size is
   * `width * scaleX`. Shapes/text bake their scale on `modified`, but a
   * just-resized element duplicated before that bake still has live
   * scale, so we fold it in here uniformly.
   */
  private rebuildConfig(
    type: ElementType,
    serialized: Record<string, unknown>,
  ): Partial<ElementConfig> {
    const num = (v: unknown, fallback: number): number =>
      typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    const str = (v: unknown): string | undefined =>
      typeof v === 'string' ? v : undefined;

    const left = num(serialized.left, 0);
    const top = num(serialized.top, 0);
    const scaleX = num(serialized.scaleX, 1);
    const scaleY = num(serialized.scaleY, 1);
    const width = num(serialized.width, 100) * scaleX;
    const height = num(serialized.height, 100) * scaleY;
    const angle = num(serialized.angle, 0);
    const opacity = num(serialized.opacity, 1);
    const base = { x: left, y: top, width, height, rotation: angle, opacity };

    const data =
      (serialized.data as Record<string, unknown> | undefined) ?? {};

    if (type === ElementType.TEXT) {
      const fontStyle = str(serialized.fontStyle);
      const textAlign = str(serialized.textAlign);
      const config: Partial<ElementConfig> & { type: ElementType.TEXT } = {
        type: ElementType.TEXT,
        ...base,
        text: str(serialized.text) ?? '',
        fontSize: num(serialized.fontSize, 32),
        fontWeight: num(serialized.fontWeight, 400),
        lineHeight: num(serialized.lineHeight, 1.2),
        letterSpacing: num(serialized.charSpacing, 0),
        color: str(serialized.fill) ?? '#111111',
        backgroundColor: str(serialized.backgroundColor) ?? null,
      };
      const fontFamily = str(serialized.fontFamily);
      if (fontFamily !== undefined) config.fontFamily = fontFamily;
      if (fontStyle === 'italic' || fontStyle === 'normal') {
        config.fontStyle = fontStyle;
      }
      if (
        textAlign === 'left' ||
        textAlign === 'center' ||
        textAlign === 'right' ||
        textAlign === 'justify'
      ) {
        config.textAlign = textAlign;
      }
      return config;
    }

    if (type === ElementType.IMAGE) {
      const objectFit = str(data.objectFit) ?? str(serialized.objectFit);
      const config: Partial<ElementConfig> & { type: ElementType.IMAGE } = {
        type: ElementType.IMAGE,
        ...base,
        src: str(data.src) ?? str(serialized.src) ?? '',
        borderRadius: num(data.borderRadius, num(serialized.rx, 0)),
      };
      if (objectFit === 'cover' || objectFit === 'contain' || objectFit === 'fill') {
        config.objectFit = objectFit;
      }
      // mediaId is NOT part of ImageElementProperties — the clone's
      // mediaId binding is re-attached in rebindClonedMedia (which writes
      // it onto data and acquires a URL-cache refcount).
      return config;
    }

    if (type === ElementType.VIDEO) {
      const videoConfig =
        (data.videoConfig as Record<string, unknown> | undefined) ?? {};
      const config: Partial<ElementConfig> & { type: ElementType.VIDEO } = {
        type: ElementType.VIDEO,
        ...base,
        src: str(videoConfig.src) ?? str(data.src) ?? str(serialized.src) ?? '',
        autoplay: typeof videoConfig.autoplay === 'boolean' ? videoConfig.autoplay : true,
        loop: typeof videoConfig.loop === 'boolean' ? videoConfig.loop : true,
        muted: typeof videoConfig.muted === 'boolean' ? videoConfig.muted : true,
      };
      if (typeof videoConfig.volume === 'number') {
        config.volume = videoConfig.volume;
      }
      const posterUrl = str(videoConfig.posterUrl) ?? str(data.posterUrl);
      if (posterUrl !== undefined) config.posterUrl = posterUrl;
      const mediaId = str(data.mediaId);
      if (mediaId !== undefined) config.mediaId = mediaId;
      if (videoConfig.isEmbed === true || data.isEmbed === true) {
        config.isEmbed = true;
        const embedUrl = str(videoConfig.embedUrl) ?? str(data.embedUrl);
        if (embedUrl !== undefined) config.embedUrl = embedUrl;
      }
      return config;
    }

    if (type === ElementType.SHAPE) {
      const config: Partial<ElementConfig> & { type: ElementType.SHAPE } = {
        type: ElementType.SHAPE,
        ...base,
        fill: str(serialized.fill) ?? DEFAULT_SHAPE_FILL,
        stroke: str(serialized.stroke) ?? 'transparent',
        strokeWidth: num(serialized.strokeWidth, 0),
        borderRadius: num(serialized.rx, 0),
      };
      // fabric serializes its primitive class on `type`; the casing varies
      // by fabric minor (v6.9 emits PascalCase 'Rect'/'Ellipse'/...), so
      // match case-insensitively and map back to our ShapeKind. Default to
      // rectangle for any unexpected primitive so the clone still renders.
      const shape = str(serialized.type)?.toLowerCase();
      if (shape === 'ellipse') config.shape = 'ellipse';
      else if (shape === 'triangle') config.shape = 'triangle';
      else if (shape === 'line') config.shape = 'line';
      else config.shape = 'rectangle';
      return config;
    }

    if (
      type === ElementType.WIDGET_CLOCK ||
      type === ElementType.WIDGET_WEATHER ||
      type === ElementType.WIDGET_RSS ||
      type === ElementType.WIDGET_QR ||
      type === ElementType.WIDGET_HTML ||
      type === ElementType.WIDGET_COUNTDOWN ||
      type === ElementType.WIDGET_SOCIAL ||
      type === ElementType.WIDGET_TABLE ||
      type === ElementType.WIDGET_CALENDAR ||
      type === ElementType.WIDGET_FX ||
      type === ElementType.WIDGET_QUEUE ||
      type === ElementType.WIDGET_CHART
    ) {
      const rawConfig =
        (data.config as Record<string, unknown> | undefined) ??
        (serialized.config as Record<string, unknown> | undefined);
      return {
        type,
        ...base,
        config: rawConfig ? { ...rawConfig } : {},
      };
    }
    throw new Error(`duplicateElement: unsupported element type ${type}`);
  }
}
