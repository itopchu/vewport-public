import type { ResolvedPlaylist } from './playlist';

/**
 * VideoWall domain types shared between the API and the web dashboard.
 *
 * A **VideoWall** is the spatial canvas of a digital-signage installation —
 * the "where things go" surface, as distinct from a Design which is the
 * "what plays" surface. A video wall is an unbounded logical pixel space — the
 * playground that screens get placed onto — holding three collections:
 *
 *  - **zones** — rectangular regions that each play a playlist; a zone
 *    is how a single physical wall is split into independent content
 *    areas (e.g. a menu board with a left "specials" zone and a right
 *    "drinks" zone).
 *  - **elements** — direct media / text / widget items placed straight
 *    onto the video wall canvas without a zone wrapper.
 *
 * The physical panels of a wall are first-class **tiles**
 * ({@link VideoWallTile} in `video-wall-tile.ts`, the `video_wall_tiles`
 * table): each tile is a pure camera whose `viewport` rectangle crops a slice
 * of the wall canvas, with its own pairing / heartbeat identity.
 *
 * `zones` and `elements` are persisted as JSONB columns on the single
 * `video_walls` row — they are always read and written together as a unit,
 * mirroring how `designs.canvas_data` is a JSONB column. The API entity,
 * the create/update DTOs, and these types must agree exactly.
 */

/**
 * An axis-aligned rectangle in the video wall's logical pixel space.
 * All values are numbers of logical pixels; `w`/`h` are non-negative.
 */
export interface VideoWallRect {
  /** X offset of the rectangle's top-left corner, logical px. */
  x: number;
  /** Y offset of the rectangle's top-left corner, logical px. */
  y: number;
  /** Width of the rectangle, logical px. */
  w: number;
  /** Height of the rectangle, logical px. */
  h: number;
}

/**
 * A "content window": a rectangular content region placed on the video wall
 * canvas that plays a playlist. Content is authored ONCE here, purely
 * spatially — a tile is a viewport and shows whichever windows its viewport
 * rectangle overlaps (the CSS-crop camera model), so a window is never assigned
 * to a specific tile.
 *
 * `playlistId` is `null` for a window that has been laid out spatially but
 * not yet assigned content.
 */
export interface Zone {
  /** Stable client-generated id, unique within the video wall. */
  id: string;
  /** Human-readable content-window name (e.g. "Specials"). */
  name: string;
  /** Position + size of the window within the video wall canvas. */
  rect: VideoWallRect;
  /** Id of the playlist this window plays, or `null` if unassigned. */
  playlistId: string | null;
}

/** The kind of a {@link DirectElement}. */
export type DirectElementKind = 'media' | 'text' | 'widget';

/**
 * A media / text / widget item placed directly on the video wall canvas,
 * outside any zone.
 *
 * `payload` is a kind-specific, open-ended bag of properties (e.g. a
 * media element's asset id, a text element's string + styling, a widget
 * element's config). It is stored verbatim in the video wall's JSONB and is
 * not interpreted by the video walls API itself — the editor and the player
 * own its shape per `kind`.
 */
export interface DirectElement {
  /** Stable client-generated id, unique within the video wall. */
  id: string;
  /** Discriminates how `payload` should be interpreted. */
  kind: DirectElementKind;
  /** Position + size of the element within the video wall canvas. */
  rect: VideoWallRect;
  /** Kind-specific properties, stored verbatim. */
  payload: Record<string, unknown>;
}

/**
 * The real-world physical dimensions of a bound screen, in millimetres.
 *
 * Supplied for bezel-accurate video-wall compositing: when several
 * screens render adjacent viewports of one video wall, the bezels create
 * physical gaps the renderer must account for so a line crossing the
 * wall stays straight. All values are millimetres.
 */
export interface VideoWallPhysical {
  /** Total panel width including bezel, mm. */
  widthMm: number;
  /** Total panel height including bezel, mm. */
  heightMm: number;
  /** Top bezel thickness, mm. */
  bezelTopMm: number;
  /** Right bezel thickness, mm. */
  bezelRightMm: number;
  /** Bottom bezel thickness, mm. */
  bezelBottomMm: number;
  /** Left bezel thickness, mm. */
  bezelLeftMm: number;
}

/**
 * A persisted video wall, as returned by the `/v1/video-walls` API.
 *
 * `createdAt` / `updatedAt` are ISO-8601 strings on the wire.
 */
export interface VideoWall {
  /** UUID primary key. */
  id: string;
  /** Owning organization id — every video wall is org-scoped. */
  organizationId: string;
  /** Human-readable video wall name. */
  name: string;
  /**
   * The virtual canvas dimensions (logical px). Playlists are placed onto
   * regions of this canvas (zones) and physical tiles crop a viewport
   * rectangle out of it. Phase 8 camera model.
   */
  virtualW: number;
  virtualH: number;
  /** Playlist-backed content regions. */
  zones: Zone[];
  /** Items placed directly on the canvas. */
  elements: DirectElement[];
  /**
   * Number of tiles ({@link VideoWallTile} rows) belonging to this wall.
   * Computed server-side on every read so lists can badge "N tiles" without
   * an extra fetch; the tiles themselves are served by
   * `GET /v1/video-walls/:id/tiles`.
   */
  tileCount: number;
  /**
   * Low-res preview image URL (schematic/render of the wall), or null when
   * none has been generated yet. Regenerated on save to stay in sync, same as
   * design/composition thumbnails.
   */
  thumbnailUrl: string | null;
  /** Creation timestamp, ISO-8601. */
  createdAt: string;
  /** Last-modification timestamp, ISO-8601. */
  updatedAt: string;
  /** Id of the user who created the video wall, or `null` if that user was deleted. */
  createdById: string | null;
  /** Id of the user who last edited the video wall, or `null` if that user was deleted. */
  lastEditedById: string | null;
}

/** Request body for `POST /v1/video-walls`. */
export interface CreateVideoWallRequest {
  /** Human-readable video wall name. */
  name: string;
  /** Virtual-canvas width in logical px — omitted defaults to 1920. */
  virtualW?: number;
  /** Virtual-canvas height in logical px — omitted defaults to 1080. */
  virtualH?: number;
  /** Initial zones — omitted defaults to an empty array. */
  zones?: Zone[];
  /** Initial direct elements — omitted defaults to an empty array. */
  elements?: DirectElement[];
}

/**
 * Request body for `PATCH /v1/video-walls/:id`.
 *
 * Every field is optional — only the supplied fields are changed. The
 * `zones` / `elements` arrays, when supplied, replace the persisted
 * collection wholesale (they are JSONB columns written as a unit, not
 * patched element-by-element).
 */
export interface UpdateVideoWallRequest {
  /** New name. */
  name?: string;
  /** New virtual-canvas width in logical px. */
  virtualW?: number;
  /** New virtual-canvas height in logical px. */
  virtualH?: number;
  /** Replacement zones collection. */
  zones?: Zone[];
  /** Replacement direct-elements collection. */
  elements?: DirectElement[];
}

/**
 * `GET /v1/video-walls` envelope — one page of video walls plus the opaque
 * keyset cursor for the next page (`null` when the last page was
 * returned).
 */
export interface VideoWallsListPage {
  /** The video walls in this page, newest first. */
  data: VideoWall[];
  /** Opaque cursor to pass back as `?cursor=` for the next page, or `null`. */
  nextCursor: string | null;
}

/**
 * A {@link Zone} fully resolved for the player: its `playlistId` has been
 * resolved into an embedded {@link ResolvedPlaylist}, ready for a
 * `PlaylistRunner` to play without a further round-trip.
 *
 * `playlist` is `null` for a zone whose `playlistId` was `null` (laid out
 * but unassigned) or whose referenced playlist no longer exists.
 */
export interface ResolvedZone {
  /** Stable zone id, unique within the video wall. */
  id: string;
  /** Human-readable zone name. */
  name: string;
  /** Position + size of the zone within the video wall canvas, logical px. */
  rect: VideoWallRect;
  /** The zone's playlist resolved for the player, or `null` if unassigned. */
  playlist: ResolvedPlaylist | null;
}

/**
 * A {@link VideoWall} resolved for one specific bound screen.
 *
 * `viewport` is THIS screen's binding viewport — the sub-rectangle of the
 * video wall canvas this screen renders, scaled to its physical resolution.
 * Every zone's playlist is embedded so the player needs no further
 * round-trips. Only zones are carried (direct elements / bezel
 * compensation are not yet rendered by the player).
 */
export interface ResolvedVideoWall {
  /** The video wall's UUID. */
  id: string;
  /** Human-readable video wall name. */
  name: string;
  /**
   * Full virtual-canvas dimensions (logical px). The player renders a div of
   * this size containing every zone in canvas coordinates, then crops it to
   * `viewport` via a CSS transform — so adjacent screens show seamlessly
   * aligned slices. Phase 8 camera model.
   */
  virtualW: number;
  virtualH: number;
  /** The slice of the canvas this screen renders, logical px. */
  viewport: VideoWallRect;
  /** Resolved, playlist-embedded zones of the video wall. */
  zones: ResolvedZone[];
  /**
   * Absolute server clock anchor (epoch ms) for clock-synced playback, or
   * `null`/omitted when the VIDEOWALL_CLOCK_SYNC flag is off. When present the
   * player aligns every zone's PlaylistRunner to the shared `videowall:tick`
   * stream so adjacent screens advance items at the same wall-clock instant.
   */
  syncEpochMs?: number | null;
}

/**
 * Pure tiling math shared by the API (`VideoWallTilesService.create`) and the
 * web editor so a newly added tile lands in the SAME non-overlapping slice
 * regardless of which surface added it.
 *
 * Historically the API and the editor placed new panels differently (every
 * new panel got the full virtual canvas vs. a 50% cascade). Routing both
 * through {@link nextTiledViewport} removes that divergence and the core
 * "every panel overlaps at the origin" chaos.
 */

/** A panel's native pixel resolution, used to derive its viewport aspect. */
export interface ViewportAspectSource {
  /** Native pixel width of the physical panel. */
  resolutionW: number;
  /** Native pixel height of the physical panel. */
  resolutionH: number;
}

/**
 * The already-placed viewports {@link nextTiledViewport} must avoid.
 * Structural on purpose: a {@link VideoWallTile} (or any object carrying a
 * `viewport` rectangle) satisfies it directly.
 */
export interface PlacedViewport {
  /** Rectangle of the video wall canvas already occupied by a panel. */
  viewport: VideoWallRect;
}

/**
 * Clamp a rectangle so it sits fully inside the `[0,0 → virtualW×virtualH]`
 * virtual canvas, never smaller than 1px. A slot computed at the canvas edge
 * is nudged back in rather than overflowing.
 */
function clampToCanvas(
  rect: VideoWallRect,
  virtualW: number,
  virtualH: number,
): VideoWallRect {
  const w = Math.max(1, Math.min(Math.round(rect.w), virtualW));
  const h = Math.max(1, Math.min(Math.round(rect.h), virtualH));
  const x = Math.max(0, Math.min(Math.round(rect.x), virtualW - w));
  const y = Math.max(0, Math.min(Math.round(rect.y), virtualH - h));
  return { x, y, w, h };
}

/** Axis-aligned overlap test for two rectangles (touching edges don't count). */
function rectsOverlap(a: VideoWallRect, b: VideoWallRect): boolean {
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

/**
 * Compute a NON-OVERLAPPING viewport for a tile being added to a video wall,
 * given the viewports already placed on it.
 *
 * The canvas is divided into a square-ish grid sized for `existing.length + 1`
 * panels (the count after this add). The new panel takes the first grid
 * slot whose cell does not overlap an existing viewport; its size follows the
 * panel's own aspect ratio (`resolutionW/resolutionH`) fitted inside the cell,
 * centred. If every cell is occupied (more panels than slots, e.g. after
 * manual edits) the panel is placed in the slot at index
 * `existing.length % slotCount` — still inside the canvas, never a full-canvas
 * crop. The very first panel fills the whole canvas (a single-tile wall is
 * the canvas).
 *
 * Pure and deterministic: no randomness, no clock — same inputs always yield
 * the same rectangle, so the API and the editor agree.
 */
export function nextTiledViewport(
  existing: readonly PlacedViewport[],
  panel: ViewportAspectSource,
  virtualW: number,
  virtualH: number,
): VideoWallRect {
  const canvasW = Math.max(1, Math.round(virtualW));
  const canvasH = Math.max(1, Math.round(virtualH));

  // A single-screen wall IS the canvas — the first panel fills it.
  if (existing.length === 0) {
    return { x: 0, y: 0, w: canvasW, h: canvasH };
  }

  const count = existing.length + 1;
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const cellW = canvasW / cols;
  const cellH = canvasH / rows;

  const aspect =
    panel.resolutionW > 0 && panel.resolutionH > 0
      ? panel.resolutionW / panel.resolutionH
      : cellW / cellH;

  /** Fit the panel's aspect inside a cell, centred. */
  const fitInCell = (col: number, row: number): VideoWallRect => {
    let w = cellW;
    let h = w / aspect;
    if (h > cellH) {
      h = cellH;
      w = h * aspect;
    }
    const x = col * cellW + (cellW - w) / 2;
    const y = row * cellH + (cellH - h) / 2;
    return clampToCanvas({ x, y, w, h }, canvasW, canvasH);
  };

  // Take the first grid cell whose fitted rect clears every existing binding.
  for (let i = 0; i < cols * rows; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const candidate = fitInCell(col, row);
    if (!existing.some((b) => rectsOverlap(candidate, b.viewport))) {
      return candidate;
    }
  }

  // Every cell already overlaps something (more bindings than slots after manual
  // edits). Fall back to a deterministic in-bounds slot — still never the full
  // canvas, so the new panel is at least nudged off the origin.
  const fallbackSlot = existing.length % (cols * rows);
  return fitInCell(fallbackSlot % cols, Math.floor(fallbackSlot / cols));
}

/**
 * Build an evenly-tiled set of viewports for a `rows × cols` grid that fills the
 * virtual canvas with no gaps — the "Grid (rows × columns)" setup affordance.
 * Returns `rows * cols` rectangles in row-major order (left-to-right, top-to-
 * bottom). Each cell is a clean integer slice of the canvas; rounding drift is
 * absorbed into the last row/column so the grid always covers the full canvas.
 */
export function gridViewports(
  rows: number,
  cols: number,
  virtualW: number,
  virtualH: number,
): VideoWallRect[] {
  const r = Math.max(1, Math.round(rows));
  const c = Math.max(1, Math.round(cols));
  const canvasW = Math.max(1, Math.round(virtualW));
  const canvasH = Math.max(1, Math.round(virtualH));
  const out: VideoWallRect[] = [];
  for (let row = 0; row < r; row += 1) {
    const y = Math.round((row * canvasH) / r);
    const yNext = Math.round(((row + 1) * canvasH) / r);
    for (let col = 0; col < c; col += 1) {
      const x = Math.round((col * canvasW) / c);
      const xNext = Math.round(((col + 1) * canvasW) / c);
      out.push({
        x,
        y,
        w: Math.max(1, xNext - x),
        h: Math.max(1, yNext - y),
      });
    }
  }
  return out;
}

/**
 * Socket.IO event name for {@link VideoWallTick} on the `/screens` namespace. */
export const VIDEOWALL_TICK_EVENT = 'videowall:tick' as const;

/** Per-region playback position within a clock-synced video wall. */
export interface VideoWallTickRegion {
  /** The zone whose playlist this position refers to. */
  zoneId: string;
  /** The playlist playing in the zone. */
  playlistId: string;
  /** Index of the item that should be on-screen at `serverTimeMs`. */
  currentItemIndex: number;
  /** Absolute server time (epoch ms) at which that item started. */
  itemStartedAtMs: number;
}

/**
 * `videowall:tick` payload — emitted on a server interval to every screen in a
 * video wall (`videowall:<id>` room) when VIDEOWALL_CLOCK_SYNC is enabled. The
 * player uses `serverTimeMs` to compute a clock offset and resync any zone that
 * has drifted past the tolerance. Additive event — players that predate Phase 8
 * simply ignore it.
 */
export interface VideoWallTick {
  videoWallId: string;
  /** Absolute server clock (epoch ms) at emit time — the sync authority. */
  serverTimeMs: number;
  /** Per-zone expected playback position. */
  regions: VideoWallTickRegion[];
}
