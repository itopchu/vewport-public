import type {
  ElementType,
  OptimizedImageWidth,
  PlayerWidgetPlugin,
} from '@vewport/shared-types';

/**
 * Per-format URL maps the renderer consumes to emit `<picture>` `<source>`
 * children. The map's value is a fully-resolved URL (NOT a storage key —
 * key→URL resolution happens at the design-fetch boundary, server-side).
 *
 * Sparse: a width slot present in `webp` may legitimately be absent from
 * `avif` if the avif transcode failed for that one rung. Both maps may be
 * empty or missing entirely; in that case the renderer falls back to the
 * single-`<img>` path.
 */
export interface RendererOptimizedVariants {
  webp?: Partial<Record<OptimizedImageWidth, string>>;
  avif?: Partial<Record<OptimizedImageWidth, string>>;
}

/**
 * Server-resolved media metadata the renderer attaches to a Fabric image
 * object's `data.media`. Track B (Session 6.7) introduced
 * `optimizedVariants` for `<picture>`/srcset emission; the field is
 * optional and absent variants fall back to the original `src`.
 */
export interface RendererMediaInfo {
  optimizedVariants?: RendererOptimizedVariants;
}

/**
 * Shape of the engine's per-element metadata persisted through
 * `fabric.Canvas.toJSON(['data'])`. Mirrors `ElementDataFields` from
 * shared-types but also carries per-type extensions the player needs
 * (e.g. `videoConfig` for video elements — the authoring canvas stores
 * videos as a `fabric.Rect` proxy with the real props hanging off here).
 */
export interface FabricElementData {
  id: string;
  layerName?: string;
  layerVisible?: boolean;
  layerLocked?: boolean;
  elementType?: ElementType | string;
  videoConfig?: {
    src: string;
    /**
     * Optional HLS master manifest URL. When present, the renderer prefers
     * adaptive bitrate streaming (native HLS on Safari, hls.js elsewhere)
     * and falls back to `src` on either a lookup failure or an
     * unsupported environment.
     */
    hlsManifestUrl?: string;
    autoplay: boolean;
    loop: boolean;
    muted: boolean;
    volume?: number;
  };
  /** Widget configuration blob. Shape varies by `elementType` (widget_clock,
   * widget_weather, …); the renderer's widget module narrows it at dispatch. */
  config?: Record<string, unknown>;
  /** Track B (Session 6.7) — server-resolved media metadata the renderer
   * uses to emit `<picture>` with srcset for image elements. Absent on
   * non-image elements and on legacy assets that pre-date the optimizer;
   * the renderer falls back to the original `src` in either case. */
  media?: RendererMediaInfo;
  /** Image fit mode authored in the designer's Image → Fit control. Mirrors
   * the editor's Fabric crop/scale so the DOM `<img>` fits the slot the same
   * way (`cover`/`contain`/`fill`). Absent ⇒ the engine default `'cover'`
   * (see `ImageElement.DEFAULTS.objectFit`). Only meaningful on image
   * elements. */
  objectFit?: 'cover' | 'contain' | 'fill';
  /** Image corner radius (design-space px) authored in the designer's
   * Image → Radius control. Mirrors the editor's rounded clip. Stored on
   * `data` (not the Fabric `rx`/`ry`, which a FabricImage neither renders
   * nor serializes). Absent/0 ⇒ square. Only meaningful on image
   * elements. */
  borderRadius?: number;
  /** Polygon shape kind (`arrow` / `star`). Both serialise as fabric
   * `polygon`, so the renderer reads this to recompute the right outline from
   * the shared geometry. Absent on non-polygon shapes. */
  shapeKind?: string;
}

/**
 * Fields every Fabric object serialises regardless of subclass. Kept
 * intentionally narrow — the renderer only consumes what it needs for
 * positioning, rotation, and opacity.
 */
export interface FabricObjectBase {
  type: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  scaleX?: number;
  scaleY?: number;
  angle?: number;
  opacity?: number;
  visible?: boolean;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  data?: FabricElementData;
}

export interface FabricTextbox extends FabricObjectBase {
  type: 'Textbox' | 'textbox' | 'IText' | 'i-text' | 'Text' | 'text';
  text: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number | string;
  fontStyle?: 'normal' | 'italic' | 'oblique';
  textAlign?: 'left' | 'center' | 'right' | 'justify';
  lineHeight?: number;
  charSpacing?: number;
  underline?: boolean;
  linethrough?: boolean;
  overline?: boolean;
  textBackgroundColor?: string;
}

export interface FabricImage extends FabricObjectBase {
  type: 'Image' | 'image';
  src?: string;
  crossOrigin?: string | null;
  /**
   * Legacy top-level corner radius. A Fabric `FabricImage` neither renders
   * nor serializes `rx`/`ry` (they're `Rect`-only props), so current designs
   * carry the radius on `data.borderRadius` instead — but pre-`data` designs
   * may still have a stray `rx`/`ry`, which `readBorderRadius` honours as a
   * fallback.
   */
  rx?: number;
  ry?: number;
}

export interface FabricRect extends FabricObjectBase {
  type: 'Rect' | 'rect';
  rx?: number;
  ry?: number;
}

export interface FabricEllipse extends FabricObjectBase {
  type: 'Ellipse' | 'ellipse';
  rx?: number;
  ry?: number;
}

export interface FabricTriangle extends FabricObjectBase {
  type: 'Triangle' | 'triangle';
}

export interface FabricLine extends FabricObjectBase {
  type: 'Line' | 'line';
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
}

export interface FabricPolygon extends FabricObjectBase {
  type: 'Polygon' | 'polygon';
  points?: { x: number; y: number }[];
}

export interface FabricGroup extends FabricObjectBase {
  type: 'Group' | 'group';
  objects?: FabricObject[];
}

export type FabricObject =
  | FabricTextbox
  | FabricImage
  | FabricRect
  | FabricEllipse
  | FabricTriangle
  | FabricLine
  | FabricPolygon
  | FabricGroup
  | FabricObjectBase;

/**
 * Output of `fabric.Canvas.toJSON(['data'])`.
 */
export interface FabricCanvasJson {
  version?: string;
  objects: FabricObject[];
  background?: string;
  backgroundColor?: string;
}

/**
 * Marker on an `onAssetError` payload saying the asset is FINE — the browser
 * simply refused to autoplay it.
 *
 * Why this exists: `onAssetError` reports "this slot is a hole" (a 404, a
 * decode failure, an unsupported type), and the player acts on that by
 * skipping the playlist item. An autoplay-blocked video is the opposite
 * situation — the poster frame is on screen and visible, it is merely paused —
 * so skipping it would replace working content with a gap. The two arrive
 * through the same callback, and `err` is `unknown`, so without a marker a
 * consumer can only string-match the message.
 *
 * Kiosks launched with `--autoplay-policy=no-user-gesture-required` never hit
 * this path; everything else can.
 */
export const AUTOPLAY_BLOCKED = 'AutoplayBlockedError' as const;

/**
 * Builds the error handed to `onAssetError` when playback is blocked rather
 * than broken. Uses `name` so the marker survives structured logging and any
 * consumer that only sees a plain `Error`.
 */
export function autoplayBlockedError(src: string): Error {
  const err = new Error('video autoplay blocked: ' + src);
  err.name = AUTOPLAY_BLOCKED;
  return err;
}

/**
 * True when an `onAssetError` payload is a blocked-autoplay signal rather than
 * a real asset failure. Consumers that degrade content (skip, hide, mark a
 * gap) MUST check this first — the content is on screen.
 */
export function isAutoplayBlockedError(err: unknown): boolean {
  return err instanceof Error && err.name === AUTOPLAY_BLOCKED;
}

/**
 * Public renderer options.
 */
export interface RenderOptions {
  /** How to fit the `design.width × design.height` stage into the container. */
  fitMode?: 'contain' | 'cover' | 'stretch';
  /** Dev-only: draws debug outlines around unsupported elements. */
  debug?: boolean;
  /** Asset failure hook (image/video `error` event, unsupported type). */
  onAssetError?: (elementId: string, err: unknown) => void;
  /** Called by widgets that fetch tenant-scoped data (weather, RSS). Returns
   * the headers to attach to outgoing requests (Bearer + X-Org-Id in the
   * designer, Bearer screen-token in the player). When absent, data-fetching
   * widgets render a "sign-in required" placeholder. */
  getAuthHeaders?: () => Record<string, string>;
  /** Base URL prefix for widget data endpoints. Defaults to `/v1` which
   * works when the renderer is hosted on the same origin as the API
   * (designer, player dev); override in tests or when same-origin cannot
   * be assumed. Trailing slash is stripped. */
  widgetsApiBaseUrl?: string;
  /** ADR 183 — the org's active third-party widget plugins, used to resolve a
   * placed `WIDGET_PLUGIN` element's `pluginId` to its bundle URL + mode + size.
   * When absent, the renderer falls back to the process registry populated by
   * `registerWidgetPlugins` (mirrors the org-fonts model). */
  orgWidgetPlugins?: PlayerWidgetPlugin[];
}

/**
 * Handle returned by `renderDesignToDOM`. Use `update` to reconcile a new
 * `DesignData` without tearing the stage down; use `dispose` to detach
 * everything (including pausing videos, clearing image srcs, ResizeObserver).
 */
export interface RenderHandle {
  readonly stage: HTMLElement;
  dispose(): void;
  update(next: import('@vewport/shared-types').DesignData): void;
  getElementById(id: string): HTMLElement | null;
}

/**
 * Lowercase-normalised fabric type for dispatch.
 */
export function normaliseFabricType(type: string): string {
  const trimmed = type.trim().toLowerCase();
  // v6 class-name aliases
  if (trimmed === 'i-text') return 'itext';
  return trimmed;
}
