'use client';

import { create } from 'zustand';
import { isWidgetKind, WIDGET_DESCRIPTORS } from '@vewport/shared-types';
import type {
  AudioTrack,
  Composition,
  Placement,
  PlacementContent,
  PlacementFitMode,
  PlacementTransform,
} from '@vewport/shared-types';

/**
 * Minimum placement edge length, in canvas pixels. Shared with the
 * editor's `snap.ts` (imported from here, mirroring how the layout
 * editor sources `MIN_ITEM_SIZE` from its store).
 */
export const MIN_ITEM_SIZE = 16;

/** Zoom clamp for the composition canvas. */
export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 4;

/**
 * Editor working state for a single Composition. The `placements` array
 * is the live working copy; `currentVersion` carries the optimistic-
 * concurrency token the save call sends as `expectedVersion`.
 */
interface CompositionEditorState {
  /** Loaded metadata (name, canvasW/H, backgroundColor, status). Placements live in `placements`. */
  composition: Composition | null;
  placements: Placement[];
  selectedId: string | null;
  zoom: number;
  snapEnabled: boolean;
  dirty: boolean;
  currentVersion: number;
  /** Toolbar toggle: hides the left (library) panel column. */
  leftPanelCollapsed: boolean;
  /** Toolbar toggle: hides the right (properties + layers) panel columns. */
  rightPanelCollapsed: boolean;

  load: (composition: Composition) => void;
  markSaved: (composition: Composition) => void;
  reset: () => void;

  select: (id: string | null) => void;
  setZoom: (zoom: number) => void;
  setSnapEnabled: (enabled: boolean) => void;
  toggleLeftPanel: () => void;
  toggleRightPanel: () => void;
  setName: (name: string) => void;
  setBackgroundColor: (color: string | null) => void;
  /** Set (or clear, with null) the composition's background audio track. */
  setAudioTrack: (track: AudioTrack | null) => void;

  /** Add a placement for the given content; returns the new placement id. */
  addPlacement: (content: PlacementContent, name?: string) => string;
  updatePlacement: (id: string, patch: Partial<Omit<Placement, 'id'>>) => void;
  setTransform: (id: string, transform: PlacementTransform) => void;
  setFitMode: (id: string, fitMode: PlacementFitMode) => void;
  setOpacity: (id: string, opacity: number) => void;
  removePlacement: (id: string) => void;

  bringForward: (id: string) => void;
  sendBackward: (id: string) => void;
  bringToFront: (id: string) => void;
  sendToBack: (id: string) => void;

  /** Undo/redo history of the persisted slice (placements + composition meta). */
  past: CompositionSnapshot[];
  future: CompositionSnapshot[];
  /**
   * Transient key that folds a continuous gesture (a drag or a burst of
   * keystrokes) into a single history entry: while it matches, no new
   * snapshot is taken. Reset to null by `select` and by undo/redo so the
   * next gesture starts a fresh entry. Not persisted.
   */
  _coalesceKey: string | null;
  /** Revert the last recorded change. No-op when there is nothing to undo. */
  undo: () => void;
  /** Re-apply the last undone change. No-op when there is nothing to redo. */
  redo: () => void;
}

/** Immutable capture of the editor's persisted slice for the history stack. */
interface CompositionSnapshot {
  composition: Composition | null;
  placements: Placement[];
  selectedId: string | null;
  dirty: boolean;
}

/** Cap on retained history entries (each direction). */
const HISTORY_LIMIT = 50;

function snapshotOf(state: CompositionEditorState): CompositionSnapshot {
  return {
    composition: state.composition,
    placements: state.placements,
    selectedId: state.selectedId,
    dirty: state.dirty,
  };
}

/**
 * Push the current persisted slice onto the undo stack before a mutation,
 * clearing the redo stack. A non-null `key` coalesces a continuous gesture:
 * the first call of the gesture snapshots the pre-gesture state and every
 * later call with the same key is a no-op (the mutation still happens, but
 * no extra snapshot is taken), so one drag = one undo step. A null `key`
 * (a discrete action) always records and resets coalescing.
 *
 * Mutations create fresh arrays/objects (never in place), so capturing the
 * pre-mutation references is a safe, cheap snapshot.
 */
function recordHistory(
  set: (partial: Partial<CompositionEditorState>) => void,
  get: () => CompositionEditorState,
  key: string | null,
): void {
  const state = get();
  if (key !== null && state._coalesceKey === key) return;
  const past = [...state.past, snapshotOf(state)];
  if (past.length > HISTORY_LIMIT) past.shift();
  set({ past, future: [], _coalesceKey: key });
}

const INITIAL: Pick<
  CompositionEditorState,
  | 'composition'
  | 'placements'
  | 'selectedId'
  | 'zoom'
  | 'snapEnabled'
  | 'dirty'
  | 'currentVersion'
  | 'leftPanelCollapsed'
  | 'rightPanelCollapsed'
  | 'past'
  | 'future'
  | '_coalesceKey'
> = {
  composition: null,
  placements: [],
  selectedId: null,
  zoom: 1,
  snapEnabled: true,
  dirty: false,
  currentVersion: 1,
  leftPanelCollapsed: false,
  rightPanelCollapsed: false,
  past: [],
  future: [],
  _coalesceKey: null,
};

function clampZoom(z: number): number {
  if (Number.isNaN(z)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/** Client-generated placement id within the renderer-safe slug charset. */
function newPlacementId(): string {
  // crypto.randomUUID() is hex + dashes — a subset of [A-Za-z0-9_-].
  return globalThis.crypto.randomUUID();
}

function nextZIndex(placements: Placement[]): number {
  return placements.reduce((max, p) => Math.max(max, p.transform.zIndex), -1) + 1;
}

/**
 * Default rect for a freshly-added placement: a third of the canvas, centred.
 * Widget placements instead default to their {@link WIDGET_DESCRIPTORS} box
 * (clamped to the canvas) — the same natural size the widget gets when
 * dropped on a design canvas — so a clock doesn't arrive as a
 * third-of-screen block.
 */
function defaultTransform(
  composition: Composition,
  placements: Placement[],
  content: PlacementContent,
): PlacementTransform {
  let w = Math.max(MIN_ITEM_SIZE, Math.round(composition.canvasW / 3));
  let h = Math.max(MIN_ITEM_SIZE, Math.round(composition.canvasH / 3));
  if (content.kind === 'widget' && isWidgetKind(content.widgetType)) {
    const box = WIDGET_DESCRIPTORS[content.widgetType];
    w = Math.max(MIN_ITEM_SIZE, Math.min(box.width, composition.canvasW));
    h = Math.max(MIN_ITEM_SIZE, Math.min(box.height, composition.canvasH));
  }
  // Cascade so successive adds don't stack exactly on top of each other.
  const step = placements.length * 32;
  const x = Math.round((composition.canvasW - w) / 2) + step;
  const y = Math.round((composition.canvasH - h) / 2) + step;
  return { x, y, w, h, rotation: 0, zIndex: nextZIndex(placements) };
}

export const useCompositionEditorStore = create<CompositionEditorState>()(
  (set, get) => ({
    ...INITIAL,

    load: (composition) =>
      set({
        composition,
        placements: composition.placements ?? [],
        selectedId: null,
        dirty: false,
        currentVersion: composition.currentVersion,
        zoom: 1,
        past: [],
        future: [],
        _coalesceKey: null,
      }),

    markSaved: (composition) =>
      set({
        composition,
        currentVersion: composition.currentVersion,
        dirty: false,
      }),

    reset: () => set({ ...INITIAL }),

    select: (id) => set({ selectedId: id, _coalesceKey: null }),

    setZoom: (zoom) => set({ zoom: clampZoom(zoom) }),

    setSnapEnabled: (enabled) => set({ snapEnabled: enabled }),

    toggleLeftPanel: () =>
      set((state) => ({ leftPanelCollapsed: !state.leftPanelCollapsed })),

    toggleRightPanel: () =>
      set((state) => ({ rightPanelCollapsed: !state.rightPanelCollapsed })),

    setName: (name) => {
      if (!get().composition) return;
      recordHistory(set, get, 'name');
      set((state) =>
        state.composition
          ? { composition: { ...state.composition, name }, dirty: true }
          : state,
      );
    },

    setBackgroundColor: (color) => {
      if (!get().composition) return;
      recordHistory(set, get, 'bgcolor');
      set((state) =>
        state.composition
          ? {
              composition: { ...state.composition, backgroundColor: color },
              dirty: true,
            }
          : state,
      );
    },

    setAudioTrack: (track) => {
      if (!get().composition) return;
      recordHistory(set, get, null);
      set((state) =>
        state.composition
          ? {
              composition: { ...state.composition, audioTrack: track },
              dirty: true,
            }
          : state,
      );
    },

    addPlacement: (content, name) => {
      const composition = get().composition;
      if (!composition) return '';
      const id = newPlacementId();
      recordHistory(set, get, null);
      set((state) => {
        const placement: Placement = {
          id,
          name,
          transform: defaultTransform(composition, state.placements, content),
          content,
          fitMode: 'contain',
          opacity: 1,
        };
        return {
          placements: [...state.placements, placement],
          selectedId: id,
          dirty: true,
          // Fold an immediate drop-reposition (setTransform on this id) into
          // this same add entry, so a drag-and-drop is a single undo step.
          _coalesceKey: 'transform:' + id,
        };
      });
      return id;
    },

    updatePlacement: (id, patch) => {
      recordHistory(set, get, null);
      set((state) => ({
        placements: state.placements.map((p) =>
          p.id === id ? { ...p, ...patch } : p,
        ),
        dirty: true,
      }));
    },

    setTransform: (id, transform) => {
      recordHistory(set, get, 'transform:' + id);
      set((state) => ({
        placements: state.placements.map((p) =>
          p.id === id ? { ...p, transform } : p,
        ),
        dirty: true,
      }));
    },

    setFitMode: (id, fitMode) => {
      recordHistory(set, get, null);
      set((state) => ({
        placements: state.placements.map((p) =>
          p.id === id ? { ...p, fitMode } : p,
        ),
        dirty: true,
      }));
    },

    setOpacity: (id, opacity) => {
      // The opacity slider commits once on release (onCommit), so each change
      // is a discrete history entry.
      recordHistory(set, get, null);
      set((state) => ({
        placements: state.placements.map((p) =>
          p.id === id ? { ...p, opacity } : p,
        ),
        dirty: true,
      }));
    },

    removePlacement: (id) => {
      recordHistory(set, get, null);
      set((state) => ({
        placements: state.placements.filter((p) => p.id !== id),
        selectedId: state.selectedId === id ? null : state.selectedId,
        dirty: true,
      }));
    },

    bringForward: (id) => reZIndex(set, get, id, 'forward'),
    sendBackward: (id) => reZIndex(set, get, id, 'backward'),
    bringToFront: (id) => reZIndex(set, get, id, 'front'),
    sendToBack: (id) => reZIndex(set, get, id, 'back'),

    undo: () => {
      const state = get();
      const prev = state.past[state.past.length - 1];
      if (!prev) return;
      set({
        composition: prev.composition,
        placements: prev.placements,
        selectedId: prev.selectedId,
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
        composition: next.composition,
        placements: next.placements,
        selectedId: next.selectedId,
        dirty: next.dirty,
        past: [...state.past, snapshotOf(state)],
        future: state.future.slice(0, -1),
        _coalesceKey: null,
      });
    },
  }),
);

type ZMove = 'forward' | 'backward' | 'front' | 'back';

/**
 * Reassign zIndex values so the target placement moves one step or to an
 * extreme. We sort by current zIndex, splice the target into its new
 * slot, then renumber 0..n-1 so the order stays dense and stable.
 */
function reZIndex(
  set: (
    partial: Partial<CompositionEditorState>,
  ) => void,
  get: () => CompositionEditorState,
  id: string,
  move: ZMove,
): void {
  const placements = get().placements;
  const ordered = [...placements].sort(
    (a, b) => a.transform.zIndex - b.transform.zIndex,
  );
  const index = ordered.findIndex((p) => p.id === id);
  if (index === -1) return;

  let target: number;
  switch (move) {
    case 'forward':
      target = Math.min(ordered.length - 1, index + 1);
      break;
    case 'backward':
      target = Math.max(0, index - 1);
      break;
    case 'front':
      target = ordered.length - 1;
      break;
    case 'back':
      target = 0;
      break;
  }
  if (target === index) return;

  const [moved] = ordered.splice(index, 1);
  if (!moved) return;
  ordered.splice(target, 0, moved);

  const byId = new Map<string, number>();
  ordered.forEach((p, i) => byId.set(p.id, i));

  recordHistory(set, get, null);
  set({
    placements: placements.map((p) => ({
      ...p,
      transform: { ...p.transform, zIndex: byId.get(p.id) ?? p.transform.zIndex },
    })),
    dirty: true,
  });
}
