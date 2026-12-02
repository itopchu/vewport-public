import { create } from 'zustand';
import type {
  DirectElement,
  DirectElementKind,
  VideoWall,
  VideoWallRect,
  VideoWallTile,
  VideoWallTileStatus,
  Zone,
} from '@vewport/shared-types';
import { gridViewports } from '@vewport/shared-types';

/**
 * Editor state for a single VideoWall — the in-memory working copy the
 * drag-and-drop editor mutates. The persisted VideoWall is loaded once,
 * edited freely here, and written back wholesale via `PATCH /v1/video-walls`
 * (zones / elements are JSONB columns replaced as a unit — see
 * `UpdateVideoWallRequest`).
 *
 * A wall's physical panels are first-class TILES: unlike zones/elements, a
 * tile is a SERVER ROW (`video_wall_tiles`) — it is not part of the
 * wholesale wall PATCH. The store keeps a parallel working copy (`tiles`,
 * keyed by tile id) with PER-TILE dirty tracking (`dirtyTileIds`); the
 * editor's save PATCHes each dirty tile individually before the wall PATCH.
 *
 * Zones and elements carry client-generated uuids; tiles carry their
 * server-issued uuids.
 */

export type SelectionKind = 'zone' | 'element' | 'tile';

export interface EditorSelection {
  kind: SelectionKind;
  /** Zone/element/tile uuid. */
  id: string;
}

/**
 * The subset of a {@link VideoWallTile} the editor may change locally and
 * persist through `PATCH /v1/video-walls/:wallId/tiles/:tileId`. Server-owned
 * fields (id, slug, status, resolution, timestamps, …) are excluded so a
 * working-copy patch can never drift them.
 */
export type TileWorkingPatch = Partial<
  Pick<
    VideoWallTile,
    | 'name'
    | 'aspectW'
    | 'aspectH'
    | 'viewport'
    | 'physical'
    | 'positionIndex'
    | 'enabled'
  >
>;

/**
 * Stable render/stack order for the tile working copies: ascending
 * `positionIndex` (the persisted order key), tie-broken by creation time
 * then id so the order is deterministic before a renumber lands.
 */
export function sortedTiles(
  tiles: Record<string, VideoWallTile>,
): VideoWallTile[] {
  return Object.values(tiles).sort(
    (a, b) =>
      a.positionIndex - b.positionIndex ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id),
  );
}

/** Minimum width/height of any item, logical px. */
export const MIN_ITEM_SIZE = 16;

interface VideoWallEditorState {
  /** Working copy of the layout, or null before load / after reset. */
  layout: VideoWall | null;
  /**
   * Working copies of this wall's tiles, keyed by tile id. Each entry is a
   * server row loaded via `listTiles` and mutated locally; edits are
   * tracked per-tile in `dirtyTileIds` and persisted by the editor's save
   * as individual tile PATCHes (never part of the wholesale wall PATCH).
   */
  tiles: Record<string, VideoWallTile>;
  /**
   * Ids of tiles whose working copy diverges from the last loaded/saved
   * server row. Always replaced with a fresh Set on mutation (never edited
   * in place) so undo/redo snapshots can capture it by reference.
   */
  dirtyTileIds: ReadonlySet<string>;
  /** The currently selected item, or null. */
  selection: EditorSelection | null;
  /** Canvas display scale (logical px → screen px multiplier). */
  zoom: number;
  /**
   * When true (the default), dragged/resized items snap to sibling
   * edges/centres within tolerance. The operator can disable this from
   * the toolbar magnet toggle when they need pixel-precise free
   * positioning.
   */
  snapEnabled: boolean;
  /** True when the working copy diverges from the last-saved layout. */
  dirty: boolean;
  /** Toolbar toggle: hides the left (layers) panel column. */
  leftPanelCollapsed: boolean;
  /** Toolbar toggle: hides the right (inspector) panel column. */
  rightPanelCollapsed: boolean;

  /** Install a freshly loaded layout as the working copy. */
  setVideoWall: (layout: VideoWall) => void;
  /** Replace the working copy with a saved server response; clears dirty. */
  markSaved: (layout: VideoWall) => void;
  /** Drop all editor state (call on unmount). */
  reset: () => void;

  /**
   * Seed the tile working copies from the server rows (load/reload).
   * Replaces the whole map and clears the per-tile dirty set; never
   * history-recorded (it is load-time state).
   */
  setTiles: (tiles: VideoWallTile[]) => void;
  /**
   * Register a freshly CREATED tile (the POST response) and select it on
   * the canvas. Not marked dirty — the local row equals the server row the
   * moment it lands. History-recorded so undo/redo walks over the add like
   * any other discrete edit (the server row itself outlives an undo).
   */
  addTile: (tile: VideoWallTile) => void;
  /**
   * Patch a tile's editable fields locally and mark it dirty. Viewport
   * rects are rounded to whole logical px. An aspect-ratio change (without
   * an explicit viewport) re-derives `viewport.h` from the kept width so
   * the on-canvas frame follows the new ratio. Coalesces per tile so a
   * drag is one undo step.
   */
  patchTile: (tileId: string, patch: TileWorkingPatch) => void;
  /**
   * Drop a tile from the working copy (and its dirty flag; clears a
   * selection pointing at it). The caller must have already DELETEd the
   * server row — this action never talks to the api, and the save path
   * only PATCHes tiles that still exist locally.
   */
  removeTile: (tileId: string) => void;
  /**
   * Install the server responses of a successful per-tile save: replaces
   * each saved row's working copy and clears its dirty flag. Not
   * history-recorded (mirrors `markSaved` for the wall).
   */
  markTilesSaved: (saved: VideoWallTile[]) => void;
  /**
   * Fork follow-up F2 — apply a live `tile:status` presence event from the
   * dashboard socket. Server truth, NOT an operator edit: it patches only
   * `status` + `lastSeenAt`, never marks the tile (or the editor) dirty,
   * never touches `dirtyTileIds`, and is never history-recorded — so the
   * inspector status badge and the toolbar "awaiting pairing" chip update
   * without creating a phantom unsaved change. No-op for a tile this editor
   * isn't holding (another wall, or the editor is closed).
   */
  applyTileStatus: (
    tileId: string,
    status: VideoWallTileStatus,
    lastSeenAt: string | null,
  ) => void;

  select: (kind: SelectionKind, id: string) => void;
  clearSelection: () => void;
  setZoom: (zoom: number) => void;
  setSnapEnabled: (enabled: boolean) => void;
  toggleLeftPanel: () => void;
  toggleRightPanel: () => void;

  setName: (name: string) => void;
  /**
   * Set the virtual-canvas dimensions (logical px) — the bounded camera
   * frame zones/tiles are placed within. Clamped to positive whole
   * pixels (min 1). Marks the working copy dirty.
   */
  setVirtualSize: (virtualW: number, virtualH: number) => void;

  /** Add a zone, select it, return its id. */
  addZone: () => string;
  /** Add a direct element of `kind`, select it, return its id. */
  addElement: (kind: DirectElementKind) => string;
  /**
   * Re-tile the wall's TILES (in stable `positionIndex` order) onto an even
   * `rows × cols` grid that fills the virtual canvas — the toolbar's
   * "Grid" setup affordance. Cells beyond the tile count are left empty for
   * tiles added next; tiles beyond the cell count keep their viewport.
   * Every re-tiled tile is marked dirty so the save PATCHes its new
   * viewport. No-op with no tiles or when nothing actually moves.
   */
  applyGrid: (rows: number, cols: number) => void;

  updateZone: (id: string, patch: Partial<Omit<Zone, 'id'>>) => void;
  updateElement: (
    id: string,
    patch: Partial<Omit<DirectElement, 'id'>>,
  ) => void;

  /** Set the geometry of any item, dispatched by selection kind. */
  setRect: (kind: SelectionKind, id: string, rect: VideoWallRect) => void;

  /**
   * Move an item within its own kind's array. Higher array index =
   * rendered later = visually on top, so `'up'` brings the item one
   * step toward the front, `'down'` sends it one step toward the back.
   * No-op when already at the relevant end.
   */
  reorderItem: (
    kind: SelectionKind,
    id: string,
    direction: 'up' | 'down',
  ) => void;

  /** Move the item to the top of its kind's stack (last array entry). */
  bringToFront: (kind: SelectionKind, id: string) => void;
  /** Move the item to the bottom of its kind's stack (first array entry). */
  sendToBack: (kind: SelectionKind, id: string) => void;

  /** Remove the currently selected item, if any. */
  removeSelected: () => void;

  /** Undo/redo history of the persisted slice (layout + tiles). */
  past: VideoWallSnapshot[];
  future: VideoWallSnapshot[];
  /**
   * Transient key that folds a continuous gesture (a drag or a burst of
   * keystrokes) into a single history entry: while it matches, no new
   * snapshot is taken. Reset to null by `select`/`clearSelection` and by
   * undo/redo so the next gesture starts a fresh entry. Not persisted.
   */
  _coalesceKey: string | null;
  /** Revert the last recorded change. No-op when there is nothing to undo. */
  undo: () => void;
  /** Re-apply the last undone change. No-op when there is nothing to redo. */
  redo: () => void;
}

/** Immutable capture of the editor's persisted slice for the history stack. */
interface VideoWallSnapshot {
  layout: VideoWall | null;
  tiles: Record<string, VideoWallTile>;
  dirtyTileIds: ReadonlySet<string>;
  selection: EditorSelection | null;
  dirty: boolean;
}

/** Cap on retained history entries (each direction). */
const HISTORY_LIMIT = 50;

function snapshotOf(state: VideoWallEditorState): VideoWallSnapshot {
  return {
    layout: state.layout,
    tiles: state.tiles,
    dirtyTileIds: state.dirtyTileIds,
    selection: state.selection,
    dirty: state.dirty,
  };
}

/**
 * Push the current persisted slice onto the undo stack before a mutation,
 * clearing the redo stack. A non-null `key` coalesces a continuous gesture:
 * the first call snapshots the pre-gesture state and every later call with
 * the same key is a no-op for history (the mutation still happens), so one
 * drag = one undo step. A null `key` (a discrete action) always records and
 * resets coalescing.
 *
 * Mutations create fresh arrays/objects (never in place), so capturing the
 * pre-mutation references is a safe, cheap snapshot.
 */
function recordHistory(
  set: (partial: Partial<VideoWallEditorState>) => void,
  get: () => VideoWallEditorState,
  key: string | null,
): void {
  const state = get();
  if (key !== null && state._coalesceKey === key) return;
  const past = [...state.past, snapshotOf(state)];
  if (past.length > HISTORY_LIMIT) past.shift();
  set({ past, future: [], _coalesceKey: key });
}

/** Round a rect's fields to whole logical pixels. */
function roundRect(rect: VideoWallRect): VideoWallRect {
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    w: Math.round(rect.w),
    h: Math.round(rect.h),
  };
}

/**
 * Fallback virtual-canvas dimensions for walls that predate the
 * `virtualW`/`virtualH` field (the api defaults to the same values, so
 * this is belt-and-suspenders for an in-flight working copy).
 */
const DEFAULT_VIRTUAL_W = 1920;
const DEFAULT_VIRTUAL_H = 1080;

/**
 * Renumber the tile working copies to match `ordered` (positionIndex =
 * array index), marking every renumbered tile dirty. Shared by the tile
 * branches of `reorderItem` / `bringToFront` / `sendToBack` — callers
 * record history BEFORE invoking (they have already established that the
 * order actually changes). No-op when every index already matches.
 */
function applyTileOrder(
  set: (partial: Partial<VideoWallEditorState>) => void,
  get: () => VideoWallEditorState,
  ordered: VideoWallTile[],
): void {
  const { tiles, dirtyTileIds } = get();
  const nextTiles = { ...tiles };
  const nextDirty = new Set(dirtyTileIds);
  let changed = false;
  ordered.forEach((tile, idx) => {
    if (tile.positionIndex !== idx) {
      nextTiles[tile.id] = { ...tile, positionIndex: idx };
      nextDirty.add(tile.id);
      changed = true;
    }
  });
  if (!changed) return;
  set({ tiles: nextTiles, dirtyTileIds: nextDirty, dirty: true });
}

/**
 * A cascading placement for a newly added item so successive adds don't
 * stack exactly on top of each other. Placement is sized as a fraction
 * of the wall's virtual canvas and anchored near its origin; the
 * operator drags the new rect wherever they want it once it appears.
 */
function placeNewRect(
  index: number,
  fracW: number,
  fracH: number,
  refW: number,
  refH: number,
): VideoWallRect {
  const w = Math.max(MIN_ITEM_SIZE, Math.round(refW * fracW));
  const h = Math.max(MIN_ITEM_SIZE, Math.round(refH * fracH));
  const step = Math.round(Math.min(refW, refH) * 0.04);
  const offset = (index % 6) * step;
  const x = Math.round(refW * 0.08) + offset;
  const y = Math.round(refH * 0.08) + offset;
  return { x, y, w, h };
}

export const useVideoWallEditorStore = create<VideoWallEditorState>((set, get) => ({
  layout: null,
  tiles: {},
  dirtyTileIds: new Set<string>(),
  selection: null,
  zoom: 1,
  snapEnabled: true,
  dirty: false,
  leftPanelCollapsed: false,
  rightPanelCollapsed: false,
  past: [],
  future: [],
  _coalesceKey: null,

  setVideoWall: (layout) =>
    set({ layout, selection: null, dirty: false, past: [], future: [], _coalesceKey: null }),

  markSaved: (layout) => set({ layout, dirty: false }),

  reset: () =>
    set({
      layout: null,
      tiles: {},
      dirtyTileIds: new Set<string>(),
      selection: null,
      zoom: 1,
      snapEnabled: true,
      dirty: false,
      leftPanelCollapsed: false,
      rightPanelCollapsed: false,
      past: [],
      future: [],
      _coalesceKey: null,
    }),

  setTiles: (tiles) =>
    set({
      tiles: Object.fromEntries(tiles.map((t) => [t.id, t])),
      dirtyTileIds: new Set<string>(),
    }),

  addTile: (tile) => {
    recordHistory(set, get, null);
    const { tiles } = get();
    set({
      tiles: { ...tiles, [tile.id]: tile },
      selection: { kind: 'tile', id: tile.id },
      _coalesceKey: null,
    });
  },

  patchTile: (tileId, patch) => {
    const { tiles } = get();
    const tile = tiles[tileId];
    if (!tile) return;
    recordHistory(set, get, 'tile:' + tileId);
    const next: VideoWallTile = {
      ...tile,
      ...patch,
      viewport: patch.viewport ? roundRect(patch.viewport) : tile.viewport,
    };
    // Aspect edit (without an explicit viewport) re-derives the frame's
    // height from the kept width so the on-canvas rect follows the new
    // ratio.
    if (
      (patch.aspectW !== undefined || patch.aspectH !== undefined) &&
      patch.viewport === undefined &&
      next.aspectW > 0 &&
      next.aspectH > 0
    ) {
      next.viewport = {
        ...next.viewport,
        h: Math.max(
          MIN_ITEM_SIZE,
          Math.round((next.viewport.w * next.aspectH) / next.aspectW),
        ),
      };
    }
    const nextDirty = new Set(get().dirtyTileIds);
    nextDirty.add(tileId);
    set({
      tiles: { ...tiles, [tileId]: next },
      dirtyTileIds: nextDirty,
      dirty: true,
    });
  },

  removeTile: (tileId) => {
    const { tiles, selection } = get();
    if (!tiles[tileId]) return;
    recordHistory(set, get, null);
    const nextTiles = { ...tiles };
    delete nextTiles[tileId];
    const nextDirty = new Set(get().dirtyTileIds);
    nextDirty.delete(tileId);
    set({
      tiles: nextTiles,
      dirtyTileIds: nextDirty,
      selection:
        selection?.kind === 'tile' && selection.id === tileId
          ? null
          : selection,
    });
  },

  markTilesSaved: (saved) => {
    const { tiles, dirtyTileIds } = get();
    const nextTiles = { ...tiles };
    const nextDirty = new Set(dirtyTileIds);
    for (const row of saved) {
      // Only replace rows that still exist locally — a tile removed while
      // its save was in flight must not resurrect.
      if (nextTiles[row.id]) nextTiles[row.id] = row;
      nextDirty.delete(row.id);
    }
    set({ tiles: nextTiles, dirtyTileIds: nextDirty });
  },

  applyTileStatus: (tileId, status, lastSeenAt) =>
    set((state) => {
      const tile = state.tiles[tileId];
      if (!tile) return state;
      if (tile.status === status && tile.lastSeenAt === lastSeenAt) {
        return state;
      }
      // Server presence, not an edit: no recordHistory, no dirty flags.
      return {
        tiles: {
          ...state.tiles,
          [tileId]: { ...tile, status, lastSeenAt },
        },
      };
    }),

  select: (kind, id) => set({ selection: { kind, id }, _coalesceKey: null }),

  clearSelection: () => set({ selection: null, _coalesceKey: null }),

  setZoom: (zoom) => set({ zoom: Math.min(4, Math.max(0.05, zoom)) }),

  setSnapEnabled: (enabled) => set({ snapEnabled: enabled }),

  toggleLeftPanel: () =>
    set((state) => ({ leftPanelCollapsed: !state.leftPanelCollapsed })),

  toggleRightPanel: () =>
    set((state) => ({ rightPanelCollapsed: !state.rightPanelCollapsed })),

  setName: (name) => {
    const { layout } = get();
    if (!layout) return;
    recordHistory(set, get, 'name');
    set({ layout: { ...layout, name }, dirty: true });
  },

  setVirtualSize: (virtualW, virtualH) => {
    const { layout } = get();
    if (!layout) return;
    recordHistory(set, get, 'virtualsize');
    const w = Math.max(1, Math.round(virtualW));
    const h = Math.max(1, Math.round(virtualH));
    set({ layout: { ...layout, virtualW: w, virtualH: h }, dirty: true });
  },

  addZone: () => {
    const { layout, selection, tiles } = get();
    if (!layout) return '';
    recordHistory(set, get, null);
    const id =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `zone-${Date.now()}-${layout.zones.length}`;
    const refW = layout.virtualW || DEFAULT_VIRTUAL_W;
    const refH = layout.virtualH || DEFAULT_VIRTUAL_H;
    // If a tile is selected, seed the new content window's rect inside that
    // tile's viewport so it lands visibly where the operator is looking;
    // otherwise place it against the full virtual canvas. Either way the
    // window is purely spatial — a tile shows whichever windows it overlaps,
    // so there is no per-tile scoping.
    const focusTile =
      selection?.kind === 'tile' ? tiles[selection.id] : undefined;
    let rect: VideoWallRect;
    if (focusTile) {
      const vp = focusTile.viewport;
      const base = placeNewRect(layout.zones.length, 0.5, 0.5, vp.w, vp.h);
      rect = { x: vp.x + base.x, y: vp.y + base.y, w: base.w, h: base.h };
    } else {
      rect = placeNewRect(layout.zones.length, 0.32, 0.32, refW, refH);
    }
    const zone: Zone = {
      id,
      name: `Window ${layout.zones.length + 1}`,
      rect,
      playlistId: null,
    };
    set({
      layout: { ...layout, zones: [...layout.zones, zone] },
      selection: { kind: 'zone', id },
      dirty: true,
    });
    return id;
  },

  addElement: (kind) => {
    const { layout } = get();
    if (!layout) return '';
    recordHistory(set, get, null);
    const id =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `el-${Date.now()}-${layout.elements.length}`;
    const refW = layout.virtualW || DEFAULT_VIRTUAL_W;
    const refH = layout.virtualH || DEFAULT_VIRTUAL_H;
    const element: DirectElement = {
      id,
      kind,
      rect: placeNewRect(layout.elements.length, 0.22, 0.16, refW, refH),
      payload: {},
    };
    set({
      layout: { ...layout, elements: [...layout.elements, element] },
      selection: { kind: 'element', id },
      dirty: true,
    });
    return id;
  },

  applyGrid: (rows, cols) => {
    const { layout, tiles, dirtyTileIds } = get();
    if (!layout) return;
    const refW = layout.virtualW || DEFAULT_VIRTUAL_W;
    const refH = layout.virtualH || DEFAULT_VIRTUAL_H;
    const cells = gridViewports(rows, cols, refW, refH);
    if (cells.length === 0) return;
    // Re-tile the EXISTING tiles (in stable positionIndex order) onto the
    // even grid; cells beyond the tile count are left empty for tiles the
    // operator adds next. Tiles beyond the cell count keep their current
    // viewport rather than being dropped. Compute the change set first so
    // a no-op grid never records a phantom history entry.
    const ordered = sortedTiles(tiles);
    const nextTiles = { ...tiles };
    const nextDirty = new Set(dirtyTileIds);
    let changed = false;
    ordered.forEach((tile, i) => {
      if (i >= cells.length) return;
      const cell = cells[i];
      if (!cell) return;
      const vp = tile.viewport;
      if (
        vp.x === cell.x &&
        vp.y === cell.y &&
        vp.w === cell.w &&
        vp.h === cell.h
      ) {
        return;
      }
      nextTiles[tile.id] = { ...tile, viewport: { ...cell } };
      nextDirty.add(tile.id);
      changed = true;
    });
    if (!changed) return;
    recordHistory(set, get, null);
    set({ tiles: nextTiles, dirtyTileIds: nextDirty, dirty: true });
  },

  updateZone: (id, patch) => {
    const { layout } = get();
    if (!layout) return;
    recordHistory(set, get, 'zone:' + id);
    set({
      layout: {
        ...layout,
        zones: layout.zones.map((z) =>
          z.id === id
            ? { ...z, ...patch, rect: patch.rect ? roundRect(patch.rect) : z.rect }
            : z,
        ),
      },
      dirty: true,
    });
  },

  updateElement: (id, patch) => {
    const { layout } = get();
    if (!layout) return;
    recordHistory(set, get, 'element:' + id);
    set({
      layout: {
        ...layout,
        elements: layout.elements.map((e) =>
          e.id === id
            ? { ...e, ...patch, rect: patch.rect ? roundRect(patch.rect) : e.rect }
            : e,
        ),
      },
      dirty: true,
    });
  },

  setRect: (kind, id, rect) => {
    if (kind === 'zone') get().updateZone(id, { rect });
    else if (kind === 'element') get().updateElement(id, { rect });
    else get().patchTile(id, { viewport: rect });
  },

  reorderItem: (kind, id, direction) => {
    const { layout } = get();
    if (!layout) return;
    function move<T>(arr: T[], idx: number, target: number): T[] | null {
      if (idx === -1) return null;
      const clamped = Math.max(0, Math.min(arr.length - 1, target));
      if (clamped === idx) return null;
      const next = [...arr];
      const item = next[idx];
      if (item === undefined) return null;
      next.splice(idx, 1);
      next.splice(clamped, 0, item);
      return next;
    }
    if (kind === 'zone') {
      const idx = layout.zones.findIndex((z) => z.id === id);
      const target = direction === 'up' ? idx + 1 : idx - 1;
      const zones = move(layout.zones, idx, target);
      if (zones) {
        recordHistory(set, get, null);
        set({ layout: { ...layout, zones }, dirty: true });
      }
    } else if (kind === 'element') {
      const idx = layout.elements.findIndex((e) => e.id === id);
      const target = direction === 'up' ? idx + 1 : idx - 1;
      const elements = move(layout.elements, idx, target);
      if (elements) {
        recordHistory(set, get, null);
        set({ layout: { ...layout, elements }, dirty: true });
      }
    } else {
      // Tiles order by their persisted positionIndex, not an array — a
      // reorder renumbers the affected tiles and marks them dirty so the
      // save PATCHes the new indices.
      const ordered = sortedTiles(get().tiles);
      const idx = ordered.findIndex((t) => t.id === id);
      const target = direction === 'up' ? idx + 1 : idx - 1;
      const moved = move(ordered, idx, target);
      if (moved) {
        recordHistory(set, get, null);
        applyTileOrder(set, get, moved);
      }
    }
  },

  bringToFront: (kind, id) => {
    const { layout } = get();
    if (!layout) return;
    if (kind === 'zone') {
      const idx = layout.zones.findIndex((z) => z.id === id);
      if (idx === -1 || idx === layout.zones.length - 1) return;
      const next = [...layout.zones];
      const item = next[idx];
      if (!item) return;
      next.splice(idx, 1);
      next.push(item);
      recordHistory(set, get, null);
      set({ layout: { ...layout, zones: next }, dirty: true });
    } else if (kind === 'element') {
      const idx = layout.elements.findIndex((e) => e.id === id);
      if (idx === -1 || idx === layout.elements.length - 1) return;
      const next = [...layout.elements];
      const item = next[idx];
      if (!item) return;
      next.splice(idx, 1);
      next.push(item);
      recordHistory(set, get, null);
      set({ layout: { ...layout, elements: next }, dirty: true });
    } else {
      const ordered = sortedTiles(get().tiles);
      const idx = ordered.findIndex((t) => t.id === id);
      if (idx === -1 || idx === ordered.length - 1) return;
      const next = [...ordered];
      const item = next[idx];
      if (!item) return;
      next.splice(idx, 1);
      next.push(item);
      recordHistory(set, get, null);
      applyTileOrder(set, get, next);
    }
  },

  sendToBack: (kind, id) => {
    const { layout } = get();
    if (!layout) return;
    if (kind === 'zone') {
      const idx = layout.zones.findIndex((z) => z.id === id);
      if (idx <= 0) return;
      const next = [...layout.zones];
      const item = next[idx];
      if (!item) return;
      next.splice(idx, 1);
      next.unshift(item);
      recordHistory(set, get, null);
      set({ layout: { ...layout, zones: next }, dirty: true });
    } else if (kind === 'element') {
      const idx = layout.elements.findIndex((e) => e.id === id);
      if (idx <= 0) return;
      const next = [...layout.elements];
      const item = next[idx];
      if (!item) return;
      next.splice(idx, 1);
      next.unshift(item);
      recordHistory(set, get, null);
      set({ layout: { ...layout, elements: next }, dirty: true });
    } else {
      const ordered = sortedTiles(get().tiles);
      const idx = ordered.findIndex((t) => t.id === id);
      if (idx <= 0) return;
      const next = [...ordered];
      const item = next[idx];
      if (!item) return;
      next.splice(idx, 1);
      next.unshift(item);
      recordHistory(set, get, null);
      applyTileOrder(set, get, next);
    }
  },

  removeSelected: () => {
    const { layout, selection } = get();
    if (!layout || !selection) return;
    if (selection.kind === 'zone') {
      recordHistory(set, get, null);
      set({
        layout: {
          ...layout,
          zones: layout.zones.filter((z) => z.id !== selection.id),
        },
        selection: null,
        dirty: true,
      });
    } else if (selection.kind === 'element') {
      recordHistory(set, get, null);
      set({
        layout: {
          ...layout,
          elements: layout.elements.filter((e) => e.id !== selection.id),
        },
        selection: null,
        dirty: true,
      });
    } else {
      // Local working-copy removal only — the tile is a SERVER ROW, so the
      // caller (the inspector's confirmed Remove-tile) must DELETE it first.
      recordHistory(set, get, null);
      const nextTiles = { ...get().tiles };
      delete nextTiles[selection.id];
      const nextDirty = new Set(get().dirtyTileIds);
      nextDirty.delete(selection.id);
      set({
        tiles: nextTiles,
        dirtyTileIds: nextDirty,
        selection: null,
      });
    }
  },

  undo: () => {
    const state = get();
    const prev = state.past[state.past.length - 1];
    if (!prev) return;
    set({
      layout: prev.layout,
      tiles: prev.tiles,
      dirtyTileIds: prev.dirtyTileIds,
      selection: prev.selection,
      dirty: prev.dirty,
      past: state.past.slice(0, -1),
      future: [...state.future, snapshotOf(state)],
      _coalesceKey: null,
    });
  },

  redo: () => {
    const state = get();
    const next = state.future[state.future.length - 1];
    if (!next) return;
    set({
      layout: next.layout,
      tiles: next.tiles,
      dirtyTileIds: next.dirtyTileIds,
      selection: next.selection,
      dirty: next.dirty,
      past: [...state.past, snapshotOf(state)],
      future: state.future.slice(0, -1),
      _coalesceKey: null,
    });
  },
}));
