import type { ElementType } from './enums';
import type { DesignAnimations } from './animation';
import type { WidgetKind } from './widgets';

/** Public sort keys accepted by the designs collection endpoint. */
export const DESIGN_SORT_FIELDS = [
  'name',
  'status',
  'createdAt',
  'updatedAt',
] as const;

export type DesignSortField = (typeof DESIGN_SORT_FIELDS)[number];

/**
 * Event names emitted by the DesignEngine public bus.
 * - `selection:changed` — selection set changed (no history entry).
 * - `object:added` / `object:removed` / `object:modified` — low-level fabric lifecycle.
 * - `canvas:modified` — coalesced "something mutated" signal driving auto-save + history.
 * - `history:changed` — after undo/redo or a new history entry is pushed.
 * - `layers:changed` — after a z-order / visibility / lock / rename op.
 * - `zoom:changed` — after setZoom / zoomAt / zoomToFit.
 * - `pan:changed` — after setPan / panBy / panToDesignPoint. Drives overlays + rulers
 *   that project design→screen but are unaffected by a zoom change alone.
 * - `viewport:changed` — after setViewportSize: the Fabric canvas DOM size changed
 *   (e.g. the scroll container was resized by panel drag or window resize).
 */
export type DesignEngineEvent =
  | 'selection:changed'
  | 'object:modified'
  | 'object:added'
  | 'object:removed'
  | 'canvas:modified'
  | 'history:changed'
  | 'layers:changed'
  | 'zoom:changed'
  | 'pan:changed'
  | 'viewport:changed'
  | 'grid:changed'
  | 'animations:changed';

export interface DesignEngineOptions {
  width: number;
  height: number;
  backgroundColor?: string;
  gridSize?: number;
  snapToGrid?: boolean;
  showRulers?: boolean;
  historyLimit?: number;
  historyDebounceMs?: number;
}

export interface ElementCommonProperties {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
}

export interface TextElementProperties extends ElementCommonProperties {
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  textAlign: 'left' | 'center' | 'right' | 'justify';
  color: string;
  lineHeight: number;
  letterSpacing: number;
  backgroundColor: string | null;
}

export interface ImageElementProperties extends ElementCommonProperties {
  src: string;
  objectFit: 'cover' | 'contain' | 'fill';
  borderRadius: number;
}

export interface VideoElementProperties extends ElementCommonProperties {
  src: string;
  autoplay: boolean;
  loop: boolean;
  muted: boolean;
  /**
   * Playback volume in the range 0..1. Only audible when {@link muted} is
   * false. Optional + absent on a pre-sound element — the renderer/player
   * treat an undefined volume as 1 (full), so the serialised shape is
   * unchanged and a legacy video renders exactly as before.
   */
  volume?: number;
  /**
   * A still-frame poster URL the renderer paints into the `<video>` before
   * the first frame decodes (and the designer canvas shows instead of a
   * black box). Sourced from the picked media asset's thumbnail when the
   * element is bound from the library. `null` / absent leaves the native
   * black box — fully backward-compatible.
   */
  posterUrl?: string | null;
  /**
   * The id of the source media asset backing this video, captured when the
   * element is picked from the library. Drives poster/thumbnail resolution
   * and a later edit-propagation binding. `null` / absent on a manually
   * entered URL.
   */
  mediaId?: string | null;
  /**
   * When true, this "video" is actually an external embed (YouTube / Vimeo /
   * webpage) framed by a sandboxed iframe instead of a `<video>`. The
   * iframe `src` is {@link embedUrl}. Absent / false on a normal direct
   * video source (fully backward-compatible — a pre-embed element has
   * neither field and renders exactly as before).
   */
  isEmbed?: boolean;
  /** The external URL to frame when {@link isEmbed} is true. */
  embedUrl?: string;
}

export type ShapeKind =
  | 'rectangle'
  | 'ellipse'
  | 'triangle'
  | 'line'
  | 'arrow'
  | 'star';

export interface ShapeElementProperties extends ElementCommonProperties {
  shape: ShapeKind;
  fill: string;
  stroke: string;
  strokeWidth: number;
  borderRadius: number;
}

export interface GroupElementProperties extends ElementCommonProperties {
  childIds: string[];
}

export interface WidgetElementProperties extends ElementCommonProperties {
  config: Record<string, unknown>;
}

export type ElementProperties =
  | ({ type: ElementType.TEXT } & TextElementProperties)
  | ({ type: ElementType.IMAGE } & ImageElementProperties)
  | ({ type: ElementType.VIDEO } & VideoElementProperties)
  | ({ type: ElementType.SHAPE } & ShapeElementProperties)
  | ({ type: ElementType.GROUP } & GroupElementProperties)
  // All widget kinds share the same property shape; the discriminant is the
  // canonical WidgetKind union so a new widget never needs editing here.
  | ({ type: WidgetKind } & WidgetElementProperties);

/**
 * Partial config accepted by `DesignEngine.addElement`. The `type` field
 * is required so the engine can dispatch to the correct factory.
 */
export type ElementConfig =
  | ({ type: ElementType.TEXT } & Partial<TextElementProperties>)
  | ({ type: ElementType.IMAGE } & Partial<ImageElementProperties>)
  | ({ type: ElementType.VIDEO } & Partial<VideoElementProperties>)
  | ({ type: ElementType.SHAPE } & Partial<ShapeElementProperties>)
  | ({ type: ElementType.GROUP } & Partial<GroupElementProperties>)
  | ({ type: WidgetKind } & Partial<WidgetElementProperties>);

export interface LayerNode {
  id: string;
  name: string;
  type: ElementType;
  visible: boolean;
  locked: boolean;
  children?: LayerNode[];
  expanded?: boolean;
}

/**
 * Legacy forward-compat slot inside the `DesignData` envelope. Session
 * 5.0 Phase 5 shipped the concrete animation schema under the sibling
 * `animations` field; this map is retained as a JSON-shaped escape
 * hatch for any future extension (e.g. global timelines) that should
 * not require a `DesignData` version bump.
 */
export type ElementAnimationMap = Record<string, unknown>;

export interface DesignDataMetadata {
  lastModified: string;
  engineVersion: string;
}

/**
 * `canvasJSON` is the output of `fabric.Canvas.toJSON(['data'])`.
 * Kept opaque at the shared-types boundary — the design-engine is
 * the only consumer that decodes it.
 */
export interface DesignData {
  version: number;
  width: number;
  height: number;
  backgroundColor: string;
  canvasJSON: Record<string, unknown>;
  layerConfig: LayerNode[];
  animationConfig: ElementAnimationMap;
  /**
   * Per-element animation specs. Nullable + optional so legacy designs
   * that pre-date Phase 5 can still hydrate (treated as "no
   * animations"). Kept separate from `animationConfig` (the forward-
   * compat map) so a migration can remove the older field later
   * without churning every serializer at once.
   */
  animations?: DesignAnimations | null;
  metadata: DesignDataMetadata;
}

/**
 * Element `data.*` fields stored on every fabric object so the engine
 * can round-trip layer state without shadowing fabric's canvas data.
 */
export interface ElementDataFields {
  id: string;
  layerName: string;
  layerVisible: boolean;
  layerLocked: boolean;
  elementType: ElementType;
}

export const DESIGN_DATA_VERSION = 1;
export const DESIGN_ENGINE_VERSION = '0.1.0';
export const DEFAULT_HISTORY_LIMIT = 50;
export const DEFAULT_HISTORY_DEBOUNCE_MS = 300;
export const DEFAULT_GRID_SIZE = 10;
export const DEFAULT_BACKGROUND_COLOR = '#ffffff';

import type { DesignStatus } from './enums';

/**
 * API shape for a Design record. The backend enforces this shape in
 * `DesignResponseDto.from(entity)` — keep them in lockstep.
 */
export interface Design {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  tags: string[];
  width: number;
  height: number;
  status: DesignStatus;
  thumbnailUrl: string | null;
  currentVersion: number;
  canvasData: DesignData | null;
  animationData: DesignAnimations | null;
  /** True when seeded by first-run onboarding (badged "Sample" in the UI,
   *  excluded from plan limits/storage, removable via "Clear samples"). */
  isSample: boolean;
  /**
   * Platform-moderation takedown stamp (Workstream E), or null. When set,
   * the design is skipped by player content resolution and refused by
   * publish/assign paths; the dashboard badges it "Disabled by Vewport"
   * with {@link disabledReason}. Only platform staff can set/clear it.
   * Optional for back-compat with payloads/fixtures minted before the
   * column existed; the server always populates it now.
   */
  disabledAt?: string | null;
  /** Operator-facing reason recorded with the takedown, or null. */
  disabledReason?: string | null;
  createdAt: string;
  updatedAt: string;
  createdById: string | null;
  lastEditedById: string | null;
}

/**
 * A DesignVersion row. Full `canvasData` is only populated in the
 * "get single version" / "restore" response; the list endpoint strips
 * it so the payload stays small.
 */
export interface DesignVersion {
  id: string;
  designId: string;
  versionNumber: number;
  canvasData: DesignData | null;
  animationData: DesignAnimations | null;
  changeNote: string | null;
  createdAt: string;
  createdById: string | null;
}

export interface DesignsListPage {
  data: Design[];
  nextCursor: string | null;
}

/**
 * Payload for the conflict-detail body returned by PUT /v1/designs/:id/canvas
 * with status 409. The web `useAutoSave` hook opens the ConflictResolutionDialog
 * with these values.
 */
export interface DesignConflictDetails {
  latestVersion: number;
  latestCanvasData: DesignData;
  latestAnimationData: DesignAnimations | null;
}

export type AutoSaveStatus =
  | { kind: 'idle' }
  | { kind: 'saving'; startedAt: number }
  | { kind: 'saved'; at: number; version: number }
  | { kind: 'retrying'; attempt: number; nextAt: number; reason: string }
  | { kind: 'conflict'; latestVersion: number }
  | { kind: 'error'; message: string };
