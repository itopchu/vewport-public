'use client';

import { create } from 'zustand';
import { shallow } from 'zustand/shallow';
import {
  AnimationCategory,
  type AnimationEasing,
  type AutoSaveStatus,
  type ShapeKind,
} from '@vewport/shared-types';

export type ActiveTool = 'select' | 'text' | 'shape' | 'image' | 'video';
export type RightPanelTab = 'properties' | 'layers' | 'animation' | 'history';

export interface TimelineContext {
  elementId: string;
  category: AnimationCategory;
}

/**
 * Identifier triple for a single keyframe selection. The tuple is
 * deliberately structural (not opaque) so callers can compare by
 * field equality without owning a registry.
 */
export interface KeyframeRef {
  elementId: string;
  lane: string;
  index: number;
}

/**
 * Clipboard entry produced by Ctrl+C over a keyframe selection.
 * `value` carries the lane-local value (number / color string /
 * shadow composite) as `unknown` because the editor surface
 * supports three lane kinds — the consumer narrows it back via
 * the lane's `LaneKind` at paste time.
 */
export interface KeyframeClipboardEntry {
  lane: string;
  time: number;
  value: unknown;
  easing?: AnimationEasing;
}

function keyframeRefEquals(a: KeyframeRef, b: KeyframeRef): boolean {
  return (
    a.elementId === b.elementId && a.lane === b.lane && a.index === b.index
  );
}

/**
 * Session 6.4 Track B + 6.6 Track B + 6.9 Track A — timeline playhead state.
 *
 * `time` is a fraction in [0, 1] of the active custom spec's
 * `durationMs`. Keeping it fractional (rather than absolute ms) makes
 * the playhead resilient to duration edits made while the panel is
 * open: a mid-timeline playhead stays mid-timeline even if the user
 * halves the duration from the inspector.
 *
 * `direction` (6.6 Track B / 6.9 Track A) cycles three states so the
 * operator can audit a custom timeline read in either direction
 * without re-authoring keyframes:
 *   - `'forward'`              — classic Play (start → end).
 *   - `'reverse-from-current'` — reverse mirror starting at the
 *     current playhead position (replaces the original 6.6 'reverse').
 *   - `'reverse-from-end'`     — reverse mirror that snaps the
 *     playhead to 1 on Play, then ticks toward 0. Lets the operator
 *     audit "exit feel" from the natural end-frame regardless of
 *     where they last scrubbed.
 *
 * The flag persists across pause/resume but resets to `'forward'` on
 * every `closeTimeline()`.
 */
export type TimelineDirection =
  | 'forward'
  | 'reverse-from-current'
  | 'reverse-from-end';

export interface TimelinePlayhead {
  time: number;
  isPlaying: boolean;
  direction: TimelineDirection;
}

interface HistoryFlags {
  canUndo: boolean;
  canRedo: boolean;
}

interface GridFlags {
  gridVisible: boolean;
  /** Grid quantiser (View ▸ Snap-to-grid). Default OFF. */
  snapEnabled: boolean;
  /** Smart alignment guides — the toolbar magnet. Default ON. */
  smartSnapEnabled: boolean;
  rulersVisible: boolean;
}

export interface DesignerState {
  // Metadata
  designId: string | null;
  designName: string;
  isDirty: boolean;

  // UI state (not in engine)
  activeTool: ActiveTool;
  activeShapeKind: ShapeKind;
  rightPanelTab: RightPanelTab;
  leftPanelCollapsed: boolean;
  rightPanelCollapsed: boolean;
  clipboard: string[];

  // Engine mirrors
  selectedIds: string[];
  canUndo: boolean;
  canRedo: boolean;
  zoom: number;
  gridVisible: boolean;
  snapEnabled: boolean;
  smartSnapEnabled: boolean;
  rulersVisible: boolean;
  canvasVersion: number;
  layerTreeVersion: number;
  /** Mirror of the number of top-level elements on the canvas. Synced
   *  from the engine's layer tree on layers:changed. Read by the
   *  designer sub-tour's behaviour-driven advance ("add an element"
   *  auto-advances once this is > 0). */
  elementCount: number;
  // Monotonic counter; bumped to ask the canvas viewport to recenter
  // on the current selection (consumed by CanvasViewport).
  focusSelectionSeq: number;

  // Animated zoom requests routed through the viewport so they use the
  // same eased tween + viewport-center anchoring as the Focus button.
  // `zoomRequestSeq` bumps every time a new request arrives; the
  // viewport reads `zoomRequest` and starts a tween.
  zoomRequestSeq: number;
  zoomRequest:
    | { kind: 'in' }
    | { kind: 'out' }
    | { kind: 'absolute'; level: number }
    | { kind: 'fit' }
    | null;

  // Persistence
  expectedVersion: number;
  autoSaveStatus: AutoSaveStatus;
  /** True when the initial canvas hydration (deserialize) failed. The canvas
   *  is then EMPTY while the server still holds the real content — autosave,
   *  the unload flush, and manual saves are hard-blocked while this is set,
   *  otherwise the first edit would persist the empty canvas over the saved
   *  design (recoverable only via version history). */
  hydrationFailed: boolean;
  saveVersionDialogOpen: boolean;
  /** Monotonic counter; bumped AFTER a design version row is created so the
   *  History panel refetches. The canvas PUT that precedes POST /versions
   *  bumps `expectedVersion` BEFORE the version row exists — refetching on
   *  that alone races ahead of the insert and shows a stale (empty) list. */
  versionsRefreshToken: number;

  // External rename trigger — when set to a layer id, the matching LayerRow
  // enters its rename input. Set by the F2 shortcut and the canvas
  // context-menu "Rename layer" action; LayerRow clears it on commit/cancel.
  renamingLayerId: string | null;

  // Timeline (custom keyframes, Session 5.5)
  timelineOpen: boolean;
  timelineContext: TimelineContext | null;
  activeKeyframes: ReadonlyArray<KeyframeRef>;
  keyframeClipboard: ReadonlyArray<KeyframeClipboardEntry>;

  // Session 6.4 Track B — playback state (shared by TimeRuler playhead
  // overlay, the Play/Pause button, and the spacebar shortcut).
  timelinePlayhead: TimelinePlayhead;

  // Actions
  setActiveTool: (tool: ActiveTool) => void;
  setActiveShapeKind: (kind: ShapeKind) => void;
  setRightPanelTab: (tab: RightPanelTab) => void;
  toggleLeftPanel: () => void;
  toggleRightPanel: () => void;
  setLeftPanelCollapsed: (collapsed: boolean) => void;
  setRightPanelCollapsed: (collapsed: boolean) => void;
  setClipboard: (ids: string[]) => void;
  setSelectedIds: (ids: string[]) => void;
  setHistoryFlags: (flags: HistoryFlags) => void;
  setZoom: (level: number) => void;
  setGridFlags: (flags: GridFlags) => void;
  bumpCanvasVersion: () => void;
  bumpLayerTreeVersion: () => void;
  setElementCount: (count: number) => void;
  requestFocusSelection: () => void;
  requestZoom: (
    request:
      | { kind: 'in' }
      | { kind: 'out' }
      | { kind: 'absolute'; level: number }
      | { kind: 'fit' },
  ) => void;
  markDirty: (dirty: boolean) => void;
  setDesignName: (name: string) => void;
  setExpectedVersion: (version: number) => void;
  setAutoSaveStatus: (status: AutoSaveStatus) => void;
  setHydrationFailed: (failed: boolean) => void;
  setSaveVersionDialogOpen: (open: boolean) => void;
  bumpVersionsRefresh: () => void;
  setRenamingLayerId: (id: string | null) => void;
  openTimeline: (ctx: TimelineContext) => void;
  closeTimeline: () => void;
  setActiveKeyframes: (list: ReadonlyArray<KeyframeRef>) => void;
  addToActiveKeyframes: (entry: KeyframeRef) => void;
  removeFromActiveKeyframes: (entry: KeyframeRef) => void;
  clearActiveKeyframes: () => void;
  setKeyframeClipboard: (
    items: ReadonlyArray<KeyframeClipboardEntry>,
  ) => void;
  setTimelinePlayheadTime: (time: number) => void;
  setTimelineIsPlaying: (isPlaying: boolean) => void;
  setTimelineDirection: (dir: TimelineDirection) => void;
  resetForNewDesign: (designId: string | null) => void;
}

const EMPTY_ACTIVE_KEYFRAMES: ReadonlyArray<KeyframeRef> = Object.freeze<
  KeyframeRef[]
>([]);
const EMPTY_KEYFRAME_CLIPBOARD: ReadonlyArray<KeyframeClipboardEntry> =
  Object.freeze<KeyframeClipboardEntry[]>([]);

const INITIAL_STATE: Pick<
  DesignerState,
  | 'designId'
  | 'designName'
  | 'isDirty'
  | 'activeTool'
  | 'activeShapeKind'
  | 'rightPanelTab'
  | 'leftPanelCollapsed'
  | 'rightPanelCollapsed'
  | 'clipboard'
  | 'selectedIds'
  | 'canUndo'
  | 'canRedo'
  | 'zoom'
  | 'gridVisible'
  | 'snapEnabled'
  | 'smartSnapEnabled'
  | 'rulersVisible'
  | 'canvasVersion'
  | 'layerTreeVersion'
  | 'elementCount'
  | 'focusSelectionSeq'
  | 'zoomRequestSeq'
  | 'zoomRequest'
  | 'expectedVersion'
  | 'autoSaveStatus'
  | 'hydrationFailed'
  | 'saveVersionDialogOpen'
  | 'versionsRefreshToken'
  | 'renamingLayerId'
  | 'timelineOpen'
  | 'timelineContext'
  | 'activeKeyframes'
  | 'keyframeClipboard'
  | 'timelinePlayhead'
> = {
  designId: null,
  designName: 'Untitled design',
  isDirty: false,
  activeTool: 'select',
  activeShapeKind: 'rectangle',
  rightPanelTab: 'properties',
  leftPanelCollapsed: false,
  rightPanelCollapsed: false,
  clipboard: [],
  selectedIds: [],
  canUndo: false,
  canRedo: false,
  zoom: 1,
  gridVisible: false,
  // Grid quantiser stays OFF; smart alignment guides default ON so a new
  // design snaps to siblings + page edges/centre like the Composition
  // editor (the "hard snap" parity).
  snapEnabled: false,
  smartSnapEnabled: true,
  rulersVisible: false,
  canvasVersion: 0,
  layerTreeVersion: 0,
  elementCount: 0,
  focusSelectionSeq: 0,
  zoomRequestSeq: 0,
  zoomRequest: null,
  expectedVersion: 1,
  autoSaveStatus: { kind: 'idle' },
  hydrationFailed: false,
  saveVersionDialogOpen: false,
  versionsRefreshToken: 0,
  renamingLayerId: null,
  timelineOpen: false,
  timelineContext: null,
  activeKeyframes: EMPTY_ACTIVE_KEYFRAMES,
  keyframeClipboard: EMPTY_KEYFRAME_CLIPBOARD,
  timelinePlayhead: { time: 0, isPlaying: false, direction: 'forward' },
};

export const useDesignerStore = create<DesignerState>()((set, get) => ({
  ...INITIAL_STATE,

  setActiveTool: (tool) => set({ activeTool: tool }),
  setActiveShapeKind: (kind) => set({ activeShapeKind: kind }),
  setRightPanelTab: (tab) => set({ rightPanelTab: tab }),
  toggleLeftPanel: () =>
    set((state) => ({ leftPanelCollapsed: !state.leftPanelCollapsed })),
  toggleRightPanel: () =>
    set((state) => ({ rightPanelCollapsed: !state.rightPanelCollapsed })),
  setLeftPanelCollapsed: (collapsed) =>
    set({ leftPanelCollapsed: collapsed }),
  setRightPanelCollapsed: (collapsed) =>
    set({ rightPanelCollapsed: collapsed }),
  setClipboard: (ids) => set({ clipboard: [...ids] }),
  setSelectedIds: (ids) =>
    set((state) => {
      if (
        state.selectedIds.length === ids.length &&
        state.selectedIds.every((id, i) => id === ids[i])
      ) {
        return state;
      }
      return { selectedIds: [...ids] };
    }),
  setHistoryFlags: ({ canUndo, canRedo }) =>
    set((state) => {
      if (state.canUndo === canUndo && state.canRedo === canRedo) {
        return state;
      }
      return { canUndo, canRedo };
    }),
  setZoom: (level) =>
    set((state) => (state.zoom === level ? state : { zoom: level })),
  setGridFlags: ({ gridVisible, snapEnabled, smartSnapEnabled, rulersVisible }) =>
    set((state) => {
      if (
        state.gridVisible === gridVisible &&
        state.snapEnabled === snapEnabled &&
        state.smartSnapEnabled === smartSnapEnabled &&
        state.rulersVisible === rulersVisible
      ) {
        return state;
      }
      return { gridVisible, snapEnabled, smartSnapEnabled, rulersVisible };
    }),
  bumpCanvasVersion: () =>
    set((state) => ({ canvasVersion: state.canvasVersion + 1 })),
  bumpLayerTreeVersion: () =>
    set((state) => ({ layerTreeVersion: state.layerTreeVersion + 1 })),
  setElementCount: (count) =>
    set((state) => (state.elementCount === count ? state : { elementCount: count })),
  requestFocusSelection: () =>
    set((state) => ({ focusSelectionSeq: state.focusSelectionSeq + 1 })),
  requestZoom: (request) =>
    set((state) => ({
      zoomRequest: request,
      zoomRequestSeq: state.zoomRequestSeq + 1,
    })),
  markDirty: (dirty) =>
    set((state) => (state.isDirty === dirty ? state : { isDirty: dirty })),
  setDesignName: (name) => set({ designName: name }),
  setExpectedVersion: (version) =>
    set((state) =>
      state.expectedVersion === version ? state : { expectedVersion: version },
    ),
  setAutoSaveStatus: (status) => set({ autoSaveStatus: status }),
  setHydrationFailed: (failed) =>
    set((state) =>
      state.hydrationFailed === failed ? state : { hydrationFailed: failed },
    ),
  setSaveVersionDialogOpen: (open) => set({ saveVersionDialogOpen: open }),
  bumpVersionsRefresh: () =>
    set((state) => ({
      versionsRefreshToken: state.versionsRefreshToken + 1,
    })),
  setRenamingLayerId: (id) => set({ renamingLayerId: id }),
  openTimeline: (ctx) =>
    set({
      timelineContext: { elementId: ctx.elementId, category: ctx.category },
      timelineOpen: true,
      activeKeyframes: EMPTY_ACTIVE_KEYFRAMES,
    }),
  closeTimeline: () =>
    set({
      timelineOpen: false,
      timelineContext: null,
      activeKeyframes: EMPTY_ACTIVE_KEYFRAMES,
      timelinePlayhead: { time: 0, isPlaying: false, direction: 'forward' },
    }),
  setActiveKeyframes: (list) =>
    set((state) => {
      if (list.length === 0) {
        return state.activeKeyframes.length === 0
          ? state
          : { activeKeyframes: EMPTY_ACTIVE_KEYFRAMES };
      }
      const next: KeyframeRef[] = list.map((entry) => ({
        elementId: entry.elementId,
        lane: entry.lane,
        index: entry.index,
      }));
      const current = state.activeKeyframes;
      if (
        current.length === next.length &&
        current.every((ref, i) => {
          const candidate = next[i];
          return candidate !== undefined && keyframeRefEquals(ref, candidate);
        })
      ) {
        return state;
      }
      return { activeKeyframes: next };
    }),
  addToActiveKeyframes: (entry) =>
    set((state) => {
      if (state.activeKeyframes.some((ref) => keyframeRefEquals(ref, entry))) {
        return state;
      }
      return {
        activeKeyframes: [
          ...state.activeKeyframes,
          { elementId: entry.elementId, lane: entry.lane, index: entry.index },
        ],
      };
    }),
  removeFromActiveKeyframes: (entry) =>
    set((state) => {
      const filtered = state.activeKeyframes.filter(
        (ref) => !keyframeRefEquals(ref, entry),
      );
      if (filtered.length === state.activeKeyframes.length) return state;
      if (filtered.length === 0) {
        return { activeKeyframes: EMPTY_ACTIVE_KEYFRAMES };
      }
      return { activeKeyframes: filtered };
    }),
  clearActiveKeyframes: () =>
    set((state) =>
      state.activeKeyframes.length === 0
        ? state
        : { activeKeyframes: EMPTY_ACTIVE_KEYFRAMES },
    ),
  setKeyframeClipboard: (items) =>
    set(() => {
      if (items.length === 0) {
        return { keyframeClipboard: EMPTY_KEYFRAME_CLIPBOARD };
      }
      const cloned: KeyframeClipboardEntry[] = items.map((item) => {
        const out: KeyframeClipboardEntry = {
          lane: item.lane,
          time: item.time,
          value: item.value,
        };
        if (item.easing !== undefined) out.easing = item.easing;
        return out;
      });
      return { keyframeClipboard: cloned };
    }),
  setTimelinePlayheadTime: (time) => {
    const clamped = Number.isFinite(time)
      ? Math.max(0, Math.min(1, time))
      : 0;
    const current = get().timelinePlayhead;
    if (current.time === clamped) return;
    set({
      timelinePlayhead: {
        time: clamped,
        isPlaying: current.isPlaying,
        direction: current.direction,
      },
    });
  },
  setTimelineIsPlaying: (isPlaying) => {
    const current = get().timelinePlayhead;
    if (current.isPlaying === isPlaying) return;
    set({
      timelinePlayhead: {
        time: current.time,
        isPlaying,
        direction: current.direction,
      },
    });
  },
  setTimelineDirection: (dir) => {
    const current = get().timelinePlayhead;
    if (current.direction === dir) return;
    set({
      timelinePlayhead: {
        time: current.time,
        isPlaying: current.isPlaying,
        direction: dir,
      },
    });
  },
  resetForNewDesign: (designId) =>
    set({ ...INITIAL_STATE, designId, designName: INITIAL_STATE.designName }),
}));

/**
 * Selector hook returning the list of element ids the timeline (and
 * timeline-preview overlay) should operate on.
 *
 * Behaviour:
 *   - Timeline closed                                                → `[]`
 *   - Timeline open + `selectedIds.length >= 2`                      → `selectedIds`
 *     (Session 6.5 Track B — multi-element keyframe display)
 *   - Timeline open + `timelineContext` set                          → `[timelineContext.elementId]`
 *     (single-element path — preserves the 6.4 visual exactly)
 *   - Timeline open + exactly one selected id (defensive fallback)   → `selectedIds`
 *   - Timeline open without any of the above                         → `[]`
 *
 * The `selectedIds.length >= 2` branch is the Track B widening that
 * lets `PropertyLane` flatten keyframes for every selected element
 * into a single colour-coded grid; the legend in `TimelinePanel`
 * keys off the same list so the diamond colour and legend dot match
 * by index.
 */
const EMPTY_ELEMENT_IDS: readonly string[] = Object.freeze([]);

export function useActiveTimelineElementIds(): readonly string[] {
  return useDesignerStore(
    (state) => {
      if (!state.timelineOpen) return EMPTY_ELEMENT_IDS;
      if (state.selectedIds.length >= 2) return state.selectedIds;
      if (state.timelineContext) {
        // Wrap a single id — tolerated by shallow equality below because
        // the produced array is structurally stable across renders for
        // the same id value.
        return [state.timelineContext.elementId];
      }
      if (state.selectedIds.length === 1) return state.selectedIds;
      return EMPTY_ELEMENT_IDS;
    },
    shallow,
  );
}

/**
 * Stable read of the current `activeKeyframes` list. Wired through
 * `shallow` so consumers re-render only when the structural identity
 * of the selection actually changes (prevents store-reset / idempotent
 * setters from invalidating subscribers).
 */
export function useActiveKeyframes(): ReadonlyArray<KeyframeRef> {
  return useDesignerStore((state) => state.activeKeyframes, shallow);
}

/**
 * Back-compat selector — collapses the array selection to a single
 * `KeyframeRef` when (and only when) exactly one keyframe is selected.
 * Returns `null` for both empty and multi-selection. Useful for code
 * paths that haven't migrated to the multi-keyframe model yet.
 */
export function useSingleActiveKeyframe(): KeyframeRef | null {
  return useDesignerStore((s) =>
    s.activeKeyframes.length === 1 ? (s.activeKeyframes[0] ?? null) : null,
  );
}
