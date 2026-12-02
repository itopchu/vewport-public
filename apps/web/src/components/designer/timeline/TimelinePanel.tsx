'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Pause, Play, Plus, SkipBack, X } from 'lucide-react';
import {
  AnimationCategory,
  type AnimationSpec,
  type DesignEngine,
  type ElementAnimations,
} from '@vewport/design-engine';
import {
  defaultCustomSpec,
  type AnimationEasing,
  type CustomAnimationSpec,
  type CustomKeyframe,
} from '@vewport/shared-types';
import { useDesignEngine } from '../DesignerEngineContext';
import {
  useActiveKeyframes,
  useActiveTimelineElementIds,
  useDesignerStore,
  type KeyframeRef,
  type TimelineDirection,
} from '@/stores/designerStore';
import { TimeRuler } from './TimeRuler';
import { PropertyLane } from './PropertyLane';
import {
  BatchKeyframePropertyEditor,
  KeyframePropertyEditor,
} from './KeyframePropertyEditor';
import { KeyframeContextMenu } from './KeyframeContextMenu';
import {
  LANE_KEYS,
  collectKeyframesForLane,
  extractLaneValue,
  getColorForElementId,
  insertKeyframe,
  moveKeyframe,
  readCustomSpecForCategory,
  removeKeyframe,
  replaceKeyframe,
  setLaneValue,
  type LaneKey,
  type LaneValue,
  type ShadowValue,
} from './utils';
import { interpolateKeyframesAt } from './interpolate';
import { usePlaybackLoop } from './usePlaybackLoop';
import { cn } from '@/lib/utils';

/**
 * Track B of Session 5.5 — bottom panel that edits a `CustomAnimationSpec`
 * via property lanes. All mutations go through
 * `DesignEngine.setElementAnimation` / `setElementEmphasis`; the
 * union's `kind: 'custom'` discriminator keeps the runner's preset
 * path untouched.
 *
 * Session 6.5 Track B widens the panel to handle multi-element
 * selection: when ≥ 2 elements are selected, every selected element's
 * keyframes render together on each lane (colour-coded per element)
 * and a legend strip appears above the time ruler. Clicking a diamond
 * targets that element's spec — the property editor writes back to
 * the correct element via the active selection's element id.
 */
export function TimelinePanel(): JSX.Element | null {
  const engine = useDesignEngine();
  const timelineContext = useDesignerStore((s) => s.timelineContext);
  const timelineOpen = useDesignerStore((s) => s.timelineOpen);
  const closeTimeline = useDesignerStore((s) => s.closeTimeline);
  const activeKeyframes = useActiveKeyframes();
  const setActiveKeyframes = useDesignerStore((s) => s.setActiveKeyframes);
  const addToActiveKeyframes = useDesignerStore(
    (s) => s.addToActiveKeyframes,
  );
  const removeFromActiveKeyframes = useDesignerStore(
    (s) => s.removeFromActiveKeyframes,
  );
  const clearActiveKeyframes = useDesignerStore(
    (s) => s.clearActiveKeyframes,
  );
  const keyframeClipboard = useDesignerStore((s) => s.keyframeClipboard);
  const setKeyframeClipboard = useDesignerStore(
    (s) => s.setKeyframeClipboard,
  );
  const playhead = useDesignerStore((s) => s.timelinePlayhead);
  const setTimelinePlayheadTime = useDesignerStore(
    (s) => s.setTimelinePlayheadTime,
  );
  const setTimelineIsPlaying = useDesignerStore((s) => s.setTimelineIsPlaying);
  const setTimelineDirection = useDesignerStore(
    (s) => s.setTimelineDirection,
  );
  const activeElementIds = useActiveTimelineElementIds();

  if (!timelineOpen || !timelineContext || !engine) return null;

  // Defensive: hook should always return at least one id while the
  // panel is open (it falls back to the timeline-context element). If
  // it ever returns empty, render nothing rather than dereferencing.
  if (activeElementIds.length === 0) return null;

  return (
    <TimelinePanelInner
      engine={engine}
      activeElementIds={activeElementIds}
      primaryElementId={activeElementIds[0] ?? timelineContext.elementId}
      category={timelineContext.category}
      activeKeyframes={activeKeyframes}
      setActiveKeyframes={setActiveKeyframes}
      addToActiveKeyframes={addToActiveKeyframes}
      removeFromActiveKeyframes={removeFromActiveKeyframes}
      clearActiveKeyframes={clearActiveKeyframes}
      keyframeClipboard={keyframeClipboard}
      setKeyframeClipboard={setKeyframeClipboard}
      closeTimeline={closeTimeline}
      playheadTime={playhead.time}
      isPlaying={playhead.isPlaying}
      direction={playhead.direction}
      setPlayheadTime={setTimelinePlayheadTime}
      setIsPlaying={setTimelineIsPlaying}
      setDirection={setTimelineDirection}
    />
  );
}

interface InnerProps {
  engine: DesignEngine;
  /**
   * Ordered list of element ids the panel renders keyframes for. Length
   * 1 = single-element mode (preserves the 6.4 visual). Length ≥ 2 =
   * multi-element mode with colour-coded diamonds + legend.
   */
  activeElementIds: readonly string[];
  /**
   * The "primary" element id used for the panel's contextual chrome
   * (header label in single-element mode, default selection target,
   * fallback when no keyframe is selected). Always equals
   * `activeElementIds[0]`.
   */
  primaryElementId: string;
  category: AnimationCategory;
  activeKeyframes: ReadonlyArray<KeyframeRef>;
  setActiveKeyframes: (list: ReadonlyArray<KeyframeRef>) => void;
  addToActiveKeyframes: (entry: KeyframeRef) => void;
  removeFromActiveKeyframes: (entry: KeyframeRef) => void;
  clearActiveKeyframes: () => void;
  keyframeClipboard: ReadonlyArray<{
    lane: string;
    time: number;
    value: unknown;
    easing?: AnimationEasing;
  }>;
  setKeyframeClipboard: (
    items: ReadonlyArray<{
      lane: string;
      time: number;
      value: unknown;
      easing?: AnimationEasing;
    }>,
  ) => void;
  closeTimeline: () => void;
  playheadTime: number;
  isPlaying: boolean;
  direction: TimelineDirection;
  setPlayheadTime: (time: number) => void;
  setIsPlaying: (isPlaying: boolean) => void;
  setDirection: (dir: TimelineDirection) => void;
}

function TimelinePanelInner({
  engine,
  activeElementIds,
  primaryElementId,
  category,
  activeKeyframes,
  setActiveKeyframes,
  addToActiveKeyframes,
  removeFromActiveKeyframes,
  clearActiveKeyframes,
  keyframeClipboard,
  setKeyframeClipboard,
  closeTimeline,
  playheadTime,
  isPlaying,
  direction,
  setPlayheadTime,
  setIsPlaying,
  setDirection,
}: InnerProps): JSX.Element {
  const [animTick, setAnimTick] = useState(0);
  // The "single-keyframe" derived view drives the property editor and
  // the per-lane selection highlight. When the user multi-selects,
  // these collapse to null and the editor switches into batch mode.
  const singleSelection: KeyframeRef | null =
    activeKeyframes.length === 1 ? (activeKeyframes[0] ?? null) : null;
  const selectedElementId: string | null = singleSelection
    ? singleSelection.elementId
    : null;
  const activeKeyframeLane: string | null = singleSelection
    ? singleSelection.lane
    : null;
  const activeKeyframeIndex: number | null = singleSelection
    ? singleSelection.index
    : null;

  useEffect(() => {
    const handler = (): void => setAnimTick((x) => x + 1);
    engine.on('animations:changed', handler);
    return () => engine.off('animations:changed', handler);
  }, [engine]);

  // Snapshot every active element's animations once per `animTick`.
  // The lanes and editor key off this map; rebuilding it inside a
  // `useMemo` keeps reference stability so child memoisation works.
  const animationsByElement: Record<string, ElementAnimations> = useMemo(() => {
    const out: Record<string, ElementAnimations> = {};
    for (const id of activeElementIds) {
      out[id] = engine.getElementAnimations(id);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, activeElementIds, animTick]);

  // SpecReader adapter the lanes pass into `collectKeyframesForLane`.
  // Reads from the snapshot above so all lanes see a consistent state
  // within a single render pass.
  const reader = useMemo(
    () => ({
      getElementAnimations: (id: string): ElementAnimations =>
        animationsByElement[id] ?? engine.getElementAnimations(id),
    }),
    [animationsByElement, engine],
  );

  // Active spec for the PRIMARY element — used for header chrome,
  // playback duration, the empty-state CTA and ruler/playhead. In
  // multi-element mode each element may carry its own custom spec, but
  // playback + ruler scale off the primary element's duration to match
  // the legend's anchor (first-selected).
  const primaryAnimations: ElementAnimations =
    animationsByElement[primaryElementId] ??
    engine.getElementAnimations(primaryElementId);
  const primaryActiveSpec = readCustomSpecForCategory(
    primaryAnimations,
    category,
  );
  const primaryElementName = resolveElementName(engine, primaryElementId);

  // Resolve the spec for whichever element currently has a keyframe
  // selected — the editor reads from THIS spec, not the primary one.
  const editorElementId =
    selectedElementId !== null && activeElementIds.includes(selectedElementId)
      ? selectedElementId
      : primaryElementId;
  const editorAnimations: ElementAnimations =
    animationsByElement[editorElementId] ??
    engine.getElementAnimations(editorElementId);
  const editorActiveSpec = readCustomSpecForCategory(
    editorAnimations,
    category,
  );

  const writeSpecForElement = useCallback(
    (id: string, next: CustomAnimationSpec) => {
      writeCategorySpec(engine, id, category, next);
    },
    [engine, category],
  );

  // Session 6.4 Track C — drag-granularity ref flag. When a
  // KeyframeHandle is being dragged, every mousemove routes through
  // `setElementCustomAnimationSilent` so the undo stack only accrues
  // ONE entry for the whole gesture. The flag flips back on mouseup,
  // at which point `pushAnimationHistory` flushes a single entry.
  const dragInProgressRef = useRef(false);
  const writeSpecSilentForElement = useCallback(
    (id: string, next: CustomAnimationSpec) => {
      writeCategorySpecSilent(engine, id, category, next);
    },
    [engine, category],
  );

  const handleSwitchToCustom = useCallback(() => {
    const fresh = defaultCustomSpec(category);
    writeCategorySpec(engine, primaryElementId, category, fresh);
  }, [engine, primaryElementId, category]);

  const handleAddKeyframeAt = useCallback(
    (time: number) => {
      // "Add keyframe" targets the PRIMARY element's spec. Multi-element
      // batch-insert is out of scope for the display-only MVP — the
      // operator can switch primary by re-selecting in a different
      // order.
      if (!primaryActiveSpec) return;
      const next = insertKeyframe(primaryActiveSpec, time);
      writeSpecForElement(primaryElementId, next);
      const newIndex = next.keyframes.findIndex(
        (k) => k.time === clamp01(time),
      );
      if (newIndex >= 0) {
        setActiveKeyframes([
          { elementId: primaryElementId, lane: 'opacity', index: newIndex },
        ]);
      } else {
        setActiveKeyframes([]);
      }
    },
    [
      primaryActiveSpec,
      primaryElementId,
      setActiveKeyframes,
      writeSpecForElement,
    ],
  );

  const handleAddKeyframeAtZero = useCallback(() => {
    handleAddKeyframeAt(0);
  }, [handleAddKeyframeAt]);

  const handleSelectKeyframe = useCallback(
    (laneKey: LaneKey, elementId: string, index: number, shiftKey: boolean) => {
      const entry: KeyframeRef = { elementId, lane: laneKey, index };
      if (shiftKey) {
        const exists = activeKeyframes.some(
          (ref) =>
            ref.elementId === entry.elementId &&
            ref.lane === entry.lane &&
            ref.index === entry.index,
        );
        if (exists) {
          removeFromActiveKeyframes(entry);
        } else {
          addToActiveKeyframes(entry);
        }
        return;
      }
      setActiveKeyframes([entry]);
    },
    [
      activeKeyframes,
      addToActiveKeyframes,
      removeFromActiveKeyframes,
      setActiveKeyframes,
    ],
  );

  // ------------------------------------------------------------------
  // Multi-keyframe drag — every selected handle on the SAME lane as
  // the dragged one shifts by the same `deltaTime` (in [0, 1] frac).
  // Cross-lane selected entries stay anchored to give the operator a
  // predictable "drag this group only" affordance. Single-handle drag
  // (length-1 selection) is the same code path: a single ref shifts
  // by delta and the path collapses to the legacy behaviour exactly.
  // ------------------------------------------------------------------
  const dragOriginRef = useRef<KeyframeRef | null>(null);
  const dragOriginTimeRef = useRef<number>(0);

  const handleMoveKeyframe = useCallback(
    (elementId: string, index: number, newTime: number) => {
      const origin = dragOriginRef.current;
      const originTime = dragOriginTimeRef.current;

      // The dragged handle's own new time. Always written — even if the
      // drag isn't part of the active selection (clicking-then-dragging
      // an unselected handle should just move that one).
      const targetIds = new Set<string>();
      const writes: Array<{ id: string; spec: CustomAnimationSpec }> = [];

      const sameLaneSelected: KeyframeRef[] = [];
      if (origin && origin.elementId === elementId && origin.index === index) {
        for (const ref of activeKeyframes) {
          if (ref.lane === origin.lane) {
            sameLaneSelected.push(ref);
          }
        }
      }

      // If the dragged handle is in the selection, batch-shift every
      // co-lane selected entry by the same delta. Otherwise just move
      // the single dragged handle.
      const isDraggedInSelection =
        origin !== null &&
        sameLaneSelected.some(
          (ref) =>
            ref.elementId === origin.elementId &&
            ref.index === origin.index &&
            ref.lane === origin.lane,
        );

      if (isDraggedInSelection && sameLaneSelected.length > 0) {
        const delta = newTime - originTime;
        // Group mutations by element so we read each spec once and
        // apply every selected shift atomically.
        const byElement = new Map<string, KeyframeRef[]>();
        for (const ref of sameLaneSelected) {
          const list = byElement.get(ref.elementId) ?? [];
          list.push(ref);
          byElement.set(ref.elementId, list);
        }
        for (const [id, refs] of byElement.entries()) {
          const animations =
            animationsByElement[id] ?? engine.getElementAnimations(id);
          const spec = readCustomSpecForCategory(animations, category);
          if (!spec) continue;
          let working: CustomAnimationSpec = spec;
          // Apply each shift in turn against the original times
          // captured at drag-start (snapshot below) so re-sorts inside
          // moveKeyframe don't compound across shifts.
          const originalTimes = spec.keyframes.map((k) => k.time);
          for (const ref of refs) {
            const baseTime = originalTimes[ref.index] ?? 0;
            // Find the keyframe whose time matches the original time
            // — moveKeyframe's sort may have reshuffled indexes inside
            // `working`, so locate by matching the snapshotted time.
            const liveIndex = working.keyframes.findIndex(
              (k) => k.time === baseTime,
            );
            if (liveIndex < 0) continue;
            working = moveKeyframe(working, liveIndex, baseTime + delta);
          }
          writes.push({ id, spec: working });
          targetIds.add(id);
        }
      } else {
        // Single-handle drag (or dragging outside the selection).
        const animations =
          animationsByElement[elementId] ??
          engine.getElementAnimations(elementId);
        const spec = readCustomSpecForCategory(animations, category);
        if (!spec) return;
        const next = moveKeyframe(spec, index, newTime);
        writes.push({ id: elementId, spec: next });
        targetIds.add(elementId);
      }

      for (const w of writes) {
        if (dragInProgressRef.current) {
          writeSpecSilentForElement(w.id, w.spec);
        } else {
          writeSpecForElement(w.id, w.spec);
        }
      }

      // Re-anchor the single-selection cursor to the dragged handle's
      // new position so the editor stays open on it. The other refs in
      // `activeKeyframes` follow naturally because their indexes are
      // re-resolved from time on the next render.
      if (!isDraggedInSelection) {
        const draggedSpec = writes.find((w) => w.id === elementId)?.spec;
        if (draggedSpec) {
          const target = clamp01(newTime);
          const nextIndex = draggedSpec.keyframes.findIndex(
            (k) => k.time === target,
          );
          if (nextIndex >= 0 && activeKeyframeLane !== null) {
            setActiveKeyframes([
              { elementId, lane: activeKeyframeLane, index: nextIndex },
            ]);
          }
        }
      }
    },
    [
      activeKeyframeLane,
      activeKeyframes,
      animationsByElement,
      category,
      engine,
      setActiveKeyframes,
      writeSpecForElement,
      writeSpecSilentForElement,
    ],
  );

  const handleMoveKeyframeStart = useCallback(
    (elementId: string, index: number) => {
      // Mark the gesture as in-progress so mousemove writes skip history.
      dragInProgressRef.current = true;
      // Snapshot the dragged handle's identity + start time so the
      // multi-handle drag can compute a stable delta even after
      // re-sorts inside `moveKeyframe`.
      const animations =
        animationsByElement[elementId] ??
        engine.getElementAnimations(elementId);
      const spec = readCustomSpecForCategory(animations, category);
      const startTime = spec?.keyframes[index]?.time ?? 0;
      const lane: string =
        activeKeyframeLane !== null ? activeKeyframeLane : 'opacity';
      dragOriginRef.current = { elementId, lane, index };
      dragOriginTimeRef.current = startTime;
    },
    [activeKeyframeLane, animationsByElement, category, engine],
  );

  const handleMoveKeyframeEnd = useCallback(() => {
    // End the gesture. `pushAnimationHistory` flushes ONE entry for the
    // whole drag (the engine's `flush()` bypasses the debounce, so a
    // follow-up click can't merge into the same entry).
    dragInProgressRef.current = false;
    dragOriginRef.current = null;
    dragOriginTimeRef.current = 0;
    engine.pushAnimationHistory();
  }, [engine]);

  const handleEditKeyframe = useCallback(
    (index: number, replacement: CustomKeyframe) => {
      if (!editorActiveSpec) return;
      const next = replaceKeyframe(editorActiveSpec, index, replacement);
      writeSpecForElement(editorElementId, next);
      const target = clamp01(replacement.time);
      const nextIndex = next.keyframes.findIndex((k) => k.time === target);
      if (nextIndex >= 0 && activeKeyframeLane !== null) {
        setActiveKeyframes([
          {
            elementId: editorElementId,
            lane: activeKeyframeLane,
            index: nextIndex,
          },
        ]);
      }
    },
    [
      activeKeyframeLane,
      editorActiveSpec,
      editorElementId,
      setActiveKeyframes,
      writeSpecForElement,
    ],
  );

  const handleDeleteKeyframe = useCallback(
    (index: number) => {
      if (!editorActiveSpec) return;
      const next = removeKeyframe(editorActiveSpec, index);
      writeSpecForElement(editorElementId, next);
      clearActiveKeyframes();
    },
    [
      clearActiveKeyframes,
      editorActiveSpec,
      editorElementId,
      writeSpecForElement,
    ],
  );

  const handleCloseEditor = useCallback(() => {
    clearActiveKeyframes();
  }, [clearActiveKeyframes]);

  // ------------------------------------------------------------------
  // Batch editor — applies a value (or easing) to every selected
  // keyframe via the existing `setLaneValue` helper. Used by the
  // KeyframePropertyEditor's batch mode (N>1 selected). The lane each
  // ref carries identifies its own writable slot, so cross-lane
  // selections all receive the lane-correct write.
  // ------------------------------------------------------------------
  const handleBatchSetValue = useCallback(
    (lane: LaneKey, value: LaneValue) => {
      const byElement = new Map<string, KeyframeRef[]>();
      for (const ref of activeKeyframes) {
        if (ref.lane !== lane) continue;
        const list = byElement.get(ref.elementId) ?? [];
        list.push(ref);
        byElement.set(ref.elementId, list);
      }
      for (const [id, refs] of byElement.entries()) {
        const animations =
          animationsByElement[id] ?? engine.getElementAnimations(id);
        const spec = readCustomSpecForCategory(animations, category);
        if (!spec) continue;
        let working: CustomAnimationSpec = spec;
        // Capture original times so re-sorts inside replaceKeyframe
        // don't desync indexes between writes.
        const originalTimes = spec.keyframes.map((k) => k.time);
        for (const ref of refs) {
          const baseTime = originalTimes[ref.index];
          if (baseTime === undefined) continue;
          const liveIndex = working.keyframes.findIndex(
            (k) => k.time === baseTime,
          );
          if (liveIndex < 0) continue;
          const original = working.keyframes[liveIndex];
          if (!original) continue;
          const replacement = setLaneValue(original, lane, value);
          working = replaceKeyframe(working, liveIndex, replacement);
        }
        writeSpecForElement(id, working);
      }
    },
    [
      activeKeyframes,
      animationsByElement,
      category,
      engine,
      writeSpecForElement,
    ],
  );

  const handleBatchSetEasing = useCallback(
    (easing: AnimationEasing | null) => {
      const byElement = new Map<string, KeyframeRef[]>();
      for (const ref of activeKeyframes) {
        const list = byElement.get(ref.elementId) ?? [];
        list.push(ref);
        byElement.set(ref.elementId, list);
      }
      for (const [id, refs] of byElement.entries()) {
        const animations =
          animationsByElement[id] ?? engine.getElementAnimations(id);
        const spec = readCustomSpecForCategory(animations, category);
        if (!spec) continue;
        let working: CustomAnimationSpec = spec;
        const originalTimes = spec.keyframes.map((k) => k.time);
        for (const ref of refs) {
          const baseTime = originalTimes[ref.index];
          if (baseTime === undefined) continue;
          const liveIndex = working.keyframes.findIndex(
            (k) => k.time === baseTime,
          );
          if (liveIndex < 0) continue;
          const original = working.keyframes[liveIndex];
          if (!original) continue;
          const replacement: CustomKeyframe = {
            time: original.time,
            properties: { ...original.properties },
          };
          if (easing !== null) replacement.easing = easing;
          working = replaceKeyframe(working, liveIndex, replacement);
        }
        writeSpecForElement(id, working);
      }
    },
    [
      activeKeyframes,
      animationsByElement,
      category,
      engine,
      writeSpecForElement,
    ],
  );

  // ------------------------------------------------------------------
  // Session 6.7 Track A — batch delete + paste-from-clipboard
  // ------------------------------------------------------------------

  /**
   * Remove every selected keyframe via a single write per owning
   * element. Indexes are sorted descending so removal-induced
   * reindexing inside one element doesn't invalidate later refs in
   * the same element. activeKeyframes is cleared at the end so the
   * editor closes; consumers re-select if they need a follow-up edit.
   */
  const handleBatchDelete = useCallback(() => {
    if (activeKeyframes.length === 0) return;
    const byElement = new Map<string, KeyframeRef[]>();
    for (const ref of activeKeyframes) {
      const list = byElement.get(ref.elementId) ?? [];
      list.push(ref);
      byElement.set(ref.elementId, list);
    }
    for (const [id, refs] of byElement.entries()) {
      const animations =
        animationsByElement[id] ?? engine.getElementAnimations(id);
      const spec = readCustomSpecForCategory(animations, category);
      if (!spec) continue;
      const sorted = [...refs].sort((a, b) => b.index - a.index);
      let working: CustomAnimationSpec = spec;
      for (const ref of sorted) {
        working = removeKeyframe(working, ref.index);
      }
      writeSpecForElement(id, working);
    }
    clearActiveKeyframes();
  }, [
    activeKeyframes,
    animationsByElement,
    category,
    clearActiveKeyframes,
    engine,
    writeSpecForElement,
  ]);

  /**
   * Append a keyframe at `targetTime` (already clamped) carrying the
   * lane-local `value`. Used by paste — `insertKeyframe` creates a
   * default-valued keyframe, then `replaceKeyframe` writes the
   * lane-correct value via `setLaneValue`. `easing` is preserved
   * verbatim from the clipboard entry.
   */
  const insertLaneKeyframe = useCallback(
    (
      spec: CustomAnimationSpec,
      lane: LaneKey,
      targetTime: number,
      value: LaneValue,
      easing: AnimationEasing | undefined,
    ): CustomAnimationSpec => {
      const inserted = insertKeyframe(spec, targetTime);
      const clampedTime = clamp01(targetTime);
      const newIndex = inserted.keyframes.findIndex(
        (k) => k.time === clampedTime,
      );
      if (newIndex < 0) return inserted;
      const fresh = inserted.keyframes[newIndex];
      if (!fresh) return inserted;
      const withValue = setLaneValue(fresh, lane, value);
      const replacement: CustomKeyframe = {
        time: withValue.time,
        properties: { ...withValue.properties },
      };
      if (easing !== undefined) replacement.easing = easing;
      return replaceKeyframe(inserted, newIndex, replacement);
    },
    [],
  );

  /**
   * Paste every clipboard entry, preserving relative offsets from the
   * earliest copied keyframe. Targets the active multi-element
   * selection if present, otherwise the timeline-context element.
   * Each affected element receives a single write that folds in every
   * pasted keyframe for that element.
   */
  const handlePasteKeyframes = useCallback(() => {
    if (keyframeClipboard.length === 0) return;
    const minClipTime = keyframeClipboard.reduce<number>(
      (min, entry) => (entry.time < min ? entry.time : min),
      keyframeClipboard[0]?.time ?? 0,
    );
    const targetIds: readonly string[] =
      activeElementIds.length > 0 ? activeElementIds : [primaryElementId];

    const writesByElement = new Map<string, CustomAnimationSpec>();
    for (const id of targetIds) {
      const animations =
        animationsByElement[id] ?? engine.getElementAnimations(id);
      const spec = readCustomSpecForCategory(animations, category);
      if (!spec) continue;
      let working: CustomAnimationSpec = spec;
      for (const entry of keyframeClipboard) {
        if (!isLaneKey(entry.lane)) continue;
        const lane: LaneKey = entry.lane;
        const target = clamp01(playheadTime + (entry.time - minClipTime));
        const narrowed = narrowClipboardValue(lane, entry.value);
        if (narrowed === null) continue;
        working = insertLaneKeyframe(
          working,
          lane,
          target,
          narrowed,
          entry.easing,
        );
      }
      writesByElement.set(id, working);
    }
    for (const [id, spec] of writesByElement.entries()) {
      writeSpecForElement(id, spec);
    }
  }, [
    activeElementIds,
    animationsByElement,
    category,
    engine,
    insertLaneKeyframe,
    keyframeClipboard,
    playheadTime,
    primaryElementId,
    writeSpecForElement,
  ]);

  /**
   * Snapshot every selected ref into a clipboard entry. The lane,
   * time, value, and (optional) easing round-trip through the
   * designer store. Cross-lane and cross-element selections are all
   * supported because each entry carries its own lane and the paste
   * routine fans out per lane.
   */
  const handleCopyKeyframes = useCallback(() => {
    if (activeKeyframes.length === 0) return;
    const entries: Array<{
      lane: string;
      time: number;
      value: unknown;
      easing?: AnimationEasing;
    }> = [];
    for (const ref of activeKeyframes) {
      if (!isLaneKey(ref.lane)) continue;
      const animations =
        animationsByElement[ref.elementId] ??
        engine.getElementAnimations(ref.elementId);
      const spec = readCustomSpecForCategory(animations, category);
      if (!spec) continue;
      const kf = spec.keyframes[ref.index];
      if (!kf) continue;
      const value = extractLaneValue(kf, ref.lane);
      const entry: {
        lane: string;
        time: number;
        value: unknown;
        easing?: AnimationEasing;
      } = {
        lane: ref.lane,
        time: kf.time,
        value,
      };
      if (kf.easing !== undefined) entry.easing = kf.easing;
      entries.push(entry);
    }
    setKeyframeClipboard(entries);
  }, [
    activeKeyframes,
    animationsByElement,
    category,
    engine,
    setKeyframeClipboard,
  ]);

  // Window-level keyboard shortcuts. Gated on `timelineOpen` (which is
  // true whenever this component is mounted — the outer
  // `TimelinePanel` returns null otherwise) and skipped when the focus
  // target is an editable form control so the operator's typing in
  // (e.g.) the time NumberInput isn't intercepted.
  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      if (isEditableTarget(e.target)) return;
      const isMod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (isMod && key === 'c') {
        if (activeKeyframes.length === 0) return;
        handleCopyKeyframes();
        e.preventDefault();
        return;
      }
      if (isMod && key === 'v') {
        if (keyframeClipboard.length === 0) return;
        handlePasteKeyframes();
        e.preventDefault();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (activeKeyframes.length === 0) return;
        handleBatchDelete();
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    activeKeyframes.length,
    handleBatchDelete,
    handleCopyKeyframes,
    handlePasteKeyframes,
    keyframeClipboard.length,
  ]);

  // ------------------------------------------------------------------
  // Session 6.8 Track A — duplicate + right-click context menu.
  //
  // Duplicate: for every selected ref, insert a near-time clone at
  // `time + 0.05` (clamped to 1) carrying the same lane value and
  // easing. Each owning element receives ONE write that folds in
  // every duplicated keyframe so the undo stack accrues a single
  // entry per gesture.
  //
  // Context menu: lives at viewport coordinates supplied by the
  // KeyframeHandle's `onContextMenu`. The state-snapshotted refs are
  // recomputed inside `handleOpenContextMenu` so a right-click on an
  // unselected diamond first folds it into `activeKeyframes` and the
  // menu's batch operations target the correct set.
  // ------------------------------------------------------------------
  const handleDuplicateKeyframes = useCallback((): void => {
    if (activeKeyframes.length === 0) return;
    const byElement = new Map<string, KeyframeRef[]>();
    for (const ref of activeKeyframes) {
      if (!isLaneKey(ref.lane)) continue;
      const list = byElement.get(ref.elementId) ?? [];
      list.push(ref);
      byElement.set(ref.elementId, list);
    }
    for (const [id, refs] of byElement.entries()) {
      const animations =
        animationsByElement[id] ?? engine.getElementAnimations(id);
      const spec = readCustomSpecForCategory(animations, category);
      if (!spec) continue;
      let working: CustomAnimationSpec = spec;
      // Snapshot original times BEFORE any inserts so multiple
      // duplicates inside one element each clone the right source
      // keyframe — `insertKeyframe` re-sorts so resolving by index
      // post-mutation desyncs.
      const snapshots: Array<{
        lane: LaneKey;
        time: number;
        value: LaneValue;
        easing: AnimationEasing | undefined;
      }> = [];
      for (const ref of refs) {
        if (!isLaneKey(ref.lane)) continue;
        const original = spec.keyframes[ref.index];
        if (!original) continue;
        const value = extractLaneValue(original, ref.lane);
        const lane: LaneKey = ref.lane;
        snapshots.push({
          lane,
          time: original.time,
          value,
          easing: original.easing,
        });
      }
      for (const snap of snapshots) {
        const targetTime = clamp01(snap.time + 0.05);
        working = insertLaneKeyframe(
          working,
          snap.lane,
          targetTime,
          snap.value,
          snap.easing,
        );
      }
      writeSpecForElement(id, working);
    }
  }, [
    activeKeyframes,
    animationsByElement,
    category,
    engine,
    insertLaneKeyframe,
    writeSpecForElement,
  ]);

  const [contextMenu, setContextMenu] = useState<{
    anchor: { x: number; y: number };
    refs: ReadonlyArray<KeyframeRef>;
  } | null>(null);

  const handleOpenContextMenu = useCallback(
    (
      elementId: string,
      laneKey: LaneKey,
      index: number,
      anchor: { x: number; y: number },
    ): void => {
      const target: KeyframeRef = { elementId, lane: laneKey, index };
      const alreadySelected = activeKeyframes.some(
        (ref) =>
          ref.elementId === target.elementId &&
          ref.lane === target.lane &&
          ref.index === target.index,
      );
      let nextRefs: ReadonlyArray<KeyframeRef>;
      if (alreadySelected) {
        nextRefs = activeKeyframes;
      } else {
        nextRefs = [target];
        setActiveKeyframes(nextRefs);
      }
      setContextMenu({ anchor, refs: nextRefs });
    },
    [activeKeyframes, setActiveKeyframes],
  );

  const handleCloseContextMenu = useCallback((): void => {
    setContextMenu(null);
  }, []);

  // ------------------------------------------------------------------
  // Session 6.9 Track A — ruler marquee fan-out across every lane.
  //
  // The ruler hands a clamped time-range plus the mouseup shift state.
  // We walk every lane, ask `collectKeyframesForLane` for the union of
  // selected elements' keyframes, and gather the ones whose times fall
  // inside the range. APPEND vs REPLACE follows the same rule as the
  // single-lane marquee: shift held → fold via `addToActiveKeyframes`,
  // shift not held → `setActiveKeyframes(refs)`.
  // ------------------------------------------------------------------
  const handleRulerMarquee = useCallback(
    (timeMin: number, timeMax: number, shiftKey: boolean): void => {
      const refs: KeyframeRef[] = [];
      for (const lane of LANE_KEYS) {
        const entries = collectKeyframesForLane(
          category,
          lane,
          activeElementIds,
          reader,
        );
        for (const entry of entries) {
          if (entry.time >= timeMin && entry.time <= timeMax) {
            refs.push({
              elementId: entry.elementId,
              lane,
              index: entry.kfIndex,
            });
          }
        }
      }
      if (shiftKey) {
        for (const ref of refs) addToActiveKeyframes(ref);
      } else {
        setActiveKeyframes(refs);
      }
    },
    [
      activeElementIds,
      addToActiveKeyframes,
      category,
      reader,
      setActiveKeyframes,
    ],
  );

  // --------------------------------------------------------------------
  // Session 6.4 Track B — playhead preview + playback loop
  // --------------------------------------------------------------------

  // RAF loop: driven by `isPlaying`. Stops itself at the end-frame and
  // pauses there. Session 6.5 Track A — `playheadTime` is forwarded as
  // `startFrac` so pressing Play after a manual scrub resumes from the
  // current playhead position rather than rewinding. Session 6.9 Track
  // A — `direction` is forwarded so the hook picks the correct loop
  // arithmetic (`reverse-from-end` ignores startFrac and pins origin
  // to 1; the snap is also applied in `handleTogglePlay` so the UI
  // mirrors the loop's internal origin).
  const durationMsForLoop = primaryActiveSpec?.durationMs ?? 1;
  usePlaybackLoop(
    durationMsForLoop,
    isPlaying && primaryActiveSpec !== null,
    playheadTime,
    useCallback(
      (nextTime: number): void => {
        setPlayheadTime(nextTime);
      },
      [setPlayheadTime],
    ),
    useCallback((): void => {
      setIsPlaying(false);
      // Snap back to the natural origin of the just-finished loop:
      // forward → 0 (matches pre-6.9 rewind-on-end), both reverse
      // modes → 1 (so a follow-up Play starts from the end again
      // rather than re-running from 0).
      if (direction === 'forward') {
        setPlayheadTime(0);
      } else {
        setPlayheadTime(1);
      }
    }, [direction, setIsPlaying, setPlayheadTime]),
    direction,
  );

  // Live-preview the interpolated style on every playhead tick. Each
  // active element gets its own preview computed off its own spec so
  // the multi-element preview stays in lock-step with the diamond
  // colours. Elements without a custom spec are skipped silently.
  useEffect(() => {
    for (const id of activeElementIds) {
      const spec = readCustomSpecForCategory(
        animationsByElement[id] ?? engine.getElementAnimations(id),
        category,
      );
      if (!spec) continue;
      const preview = interpolateKeyframesAt(spec, playheadTime);
      engine.previewElementStyle(id, preview);
    }
  }, [
    engine,
    activeElementIds,
    animationsByElement,
    category,
    playheadTime,
  ]);

  // Reset every active element's preview sidecar when the panel closes,
  // the targets change, or the engine is swapped. Capturing the id
  // list in the cleanup closure ensures we reset the same elements we
  // applied previews to.
  useEffect(() => {
    const idsAtMount = [...activeElementIds];
    return () => {
      for (const id of idsAtMount) {
        engine.previewElementStyleReset(id);
      }
    };
  }, [engine, activeElementIds]);

  const handleTogglePlay = useCallback((): void => {
    if (!primaryActiveSpec) return;
    // Session 6.9 Track A — entering Play in `reverse-from-end` snaps
    // the playhead to 1 first so the operator visibly sees the
    // end-frame BEFORE the reverse loop begins. The order matters:
    // setPlayheadTime first, then setIsPlaying, so the RAF loop's
    // dep array (which includes startFrac) re-binds with the correct
    // origin even though `reverse-from-end` ignores startFrac in the
    // hook itself — the explicit snap is what the user sees.
    if (!isPlaying && direction === 'reverse-from-end') {
      setPlayheadTime(1);
    }
    setIsPlaying(!isPlaying);
  }, [
    direction,
    isPlaying,
    primaryActiveSpec,
    setIsPlaying,
    setPlayheadTime,
  ]);

  const isMulti = activeElementIds.length > 1;
  const headerLabel = isMulti
    ? activeElementIds.length + ' elements'
    : primaryElementName;

  return (
    <section
      data-testid="timeline-panel"
      data-multi-element={isMulti ? 'true' : 'false'}
      className="flex h-60 flex-col border-t border-border bg-bg-secondary"
    >
      <header className="flex items-center justify-between gap-3 border-b border-border bg-bg-secondary px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-text-primary">
            Timeline
          </span>
          <span className="block truncate text-xs text-text-tertiary">
            {headerLabel}
          </span>
          <span className="rounded-full bg-bg-tertiary px-2 py-0.5 text-3xs uppercase tracking-wide text-text-tertiary">
            {categoryLabel(category)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {primaryActiveSpec && (
            <button
              type="button"
              onClick={handleTogglePlay}
              aria-label={isPlaying ? 'Pause timeline' : 'Play timeline'}
              aria-pressed={isPlaying}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border text-text-secondary transition-colors hover:border-[color:var(--border-2)] hover:text-text-primary"
              data-testid="timeline-play-toggle"
            >
              {isPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            </button>
          )}
          {primaryActiveSpec && (
            <button
              type="button"
              onClick={() => setDirection(nextDirection(direction))}
              aria-label={directionAriaLabel(direction)}
              aria-pressed={direction !== 'forward'}
              data-direction={direction}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border text-text-secondary transition-colors hover:border-[color:var(--border-2)] hover:text-text-primary aria-pressed:bg-accent-primary/10 aria-pressed:text-accent-primary"
              data-testid="timeline-direction-toggle"
            >
              {direction === 'forward' && <Play className="h-3 w-3" />}
              {direction === 'reverse-from-current' && <ArrowLeft className="h-3 w-3" />}
              {direction === 'reverse-from-end' && <SkipBack className="h-3 w-3" />}
            </button>
          )}
          {primaryActiveSpec && (
            <button
              type="button"
              onClick={handleAddKeyframeAtZero}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent-primary px-3 py-1.5 text-xs font-medium text-[color:var(--accent-on)] transition-colors hover:bg-accent-primary-hover"
              data-testid="timeline-add-keyframe"
            >
              <Plus className="h-3 w-3" />
              Add keyframe
            </button>
          )}
          <button
            type="button"
            onClick={closeTimeline}
            className="inline-flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-xs text-text-secondary transition-colors hover:border-[color:var(--border-2)] hover:text-text-primary"
            data-testid="timeline-close"
          >
            <X className="h-3 w-3" />
            Close
          </button>
        </div>
      </header>

      {isMulti && (
        <ElementLegend
          activeElementIds={activeElementIds}
          engine={engine}
          selectedElementId={selectedElementId}
        />
      )}

      {!primaryActiveSpec ? (
        <EmptyState onSwitchToCustom={handleSwitchToCustom} />
      ) : (
        <TimelineBody
          category={category}
          activeElementIds={activeElementIds}
          activeKeyframes={activeKeyframes}
          reader={reader}
          primaryActiveSpec={primaryActiveSpec}
          editorElementId={editorElementId}
          editorActiveSpec={editorActiveSpec}
          selectedElementId={selectedElementId}
          activeKeyframeLane={activeKeyframeLane}
          activeKeyframeIndex={activeKeyframeIndex}
          onSelectKeyframe={handleSelectKeyframe}
          onMoveKeyframe={handleMoveKeyframe}
          onMoveKeyframeStart={handleMoveKeyframeStart}
          onMoveKeyframeEnd={handleMoveKeyframeEnd}
          onAddKeyframe={handleAddKeyframeAt}
          onEditKeyframe={handleEditKeyframe}
          onDeleteKeyframe={handleDeleteKeyframe}
          onCloseEditor={handleCloseEditor}
          onBatchSetValue={handleBatchSetValue}
          onBatchSetEasing={handleBatchSetEasing}
          onBatchDelete={handleBatchDelete}
          playheadTime={playheadTime}
          onSeek={setPlayheadTime}
          onMarqueeSelect={(refs, shiftKey) => {
            if (shiftKey) {
              for (const r of refs) addToActiveKeyframes(r);
            } else {
              setActiveKeyframes(refs);
            }
          }}
          onMarqueeSelectAcrossLanes={handleRulerMarquee}
          onContextMenuKeyframe={handleOpenContextMenu}
        />
      )}
      {contextMenu !== null && (
        <KeyframeContextMenu
          activeKeyframes={contextMenu.refs}
          engine={engine}
          category={category}
          anchor={contextMenu.anchor}
          onCopy={handleCopyKeyframes}
          onPaste={handlePasteKeyframes}
          onDuplicate={handleDuplicateKeyframes}
          onDelete={handleBatchDelete}
          onSetEasing={handleBatchSetEasing}
          onClose={handleCloseContextMenu}
        />
      )}
    </section>
  );
}

interface ElementLegendProps {
  activeElementIds: readonly string[];
  engine: DesignEngine;
  selectedElementId: string | null;
}

function ElementLegend({
  activeElementIds,
  engine,
  selectedElementId,
}: ElementLegendProps): JSX.Element {
  return (
    <div
      data-testid="timeline-element-legend"
      className="flex flex-wrap items-center gap-3 border-b border-border bg-bg-secondary px-3 py-1.5 text-xs"
    >
      <span className="text-3xs uppercase tracking-wide text-text-tertiary">
        Elements
      </span>
      {activeElementIds.map((id, idx) => {
        const color = getColorForElementId(id, activeElementIds);
        const name = resolveElementName(engine, id);
        const isActive = selectedElementId === id;
        return (
          <div
            key={id}
            data-testid={'timeline-legend-entry-' + id}
            data-element-id={id}
            data-element-color={color}
            className={cn(
              'flex items-center gap-1.5 rounded-full border px-2 py-0.5 transition-colors',
              isActive
                ? 'border-border-focus bg-bg-tertiary text-text-primary'
                : 'border-border/40 text-text-secondary',
            )}
          >
            <span
              data-testid={'timeline-legend-dot-' + id}
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: color }}
              aria-hidden="true"
            />
            <span className="block truncate" title={name}>
              {name === id ? 'Element ' + (idx + 1) : name}
            </span>
          </div>
        );
      })}
    </div>
  );
}

interface TimelineBodyProps {
  category: AnimationCategory;
  activeElementIds: readonly string[];
  activeKeyframes: ReadonlyArray<KeyframeRef>;
  reader: { getElementAnimations: (id: string) => ElementAnimations };
  primaryActiveSpec: CustomAnimationSpec;
  editorElementId: string;
  editorActiveSpec: CustomAnimationSpec | null;
  selectedElementId: string | null;
  activeKeyframeLane: string | null;
  activeKeyframeIndex: number | null;
  onSelectKeyframe: (
    laneKey: LaneKey,
    elementId: string,
    index: number,
    shiftKey: boolean,
  ) => void;
  onMoveKeyframe: (
    elementId: string,
    index: number,
    newTime: number,
  ) => void;
  onMoveKeyframeStart: (elementId: string, index: number) => void;
  onMoveKeyframeEnd: (elementId: string, index: number) => void;
  onAddKeyframe: (time: number) => void;
  onEditKeyframe: (index: number, replacement: CustomKeyframe) => void;
  onDeleteKeyframe: (index: number) => void;
  onCloseEditor: () => void;
  onBatchSetValue: (lane: LaneKey, value: LaneValue) => void;
  onBatchSetEasing: (easing: AnimationEasing | null) => void;
  onBatchDelete: () => void;
  playheadTime: number;
  onSeek: (time: number) => void;
  /**
   * Session 6.8 Track A — fan-out marquee selection. The lane resolves
   * the time-range hit and hands the parent the resulting refs +
   * shift-state; the panel decides between APPEND and REPLACE.
   */
  onMarqueeSelect: (
    refs: ReadonlyArray<KeyframeRef>,
    shiftKey: boolean,
  ) => void;
  /**
   * Session 6.9 Track A — ruler marquee fan-out. Fired on mouseup of a
   * ruler drag exceeding `MARQUEE_THRESHOLD_PX`; the panel walks every
   * lane and selects the keyframes whose times fall inside the range.
   */
  onMarqueeSelectAcrossLanes: (
    timeMin: number,
    timeMax: number,
    shiftKey: boolean,
  ) => void;
  /**
   * Session 6.8 Track A — right-click on a keyframe diamond. Forwarded
   * verbatim from `KeyframeHandle`'s `onContextMenu` plus the lane
   * key, so the panel can build a `KeyframeRef` and decide whether to
   * fold the diamond into the current selection.
   */
  onContextMenuKeyframe: (
    elementId: string,
    laneKey: LaneKey,
    index: number,
    anchor: { x: number; y: number },
  ) => void;
}

function TimelineBody({
  category,
  activeElementIds,
  activeKeyframes,
  reader,
  primaryActiveSpec,
  editorElementId,
  editorActiveSpec,
  selectedElementId,
  activeKeyframeLane,
  activeKeyframeIndex,
  onSelectKeyframe,
  onMoveKeyframe,
  onMoveKeyframeStart,
  onMoveKeyframeEnd,
  onAddKeyframe,
  onEditKeyframe,
  onDeleteKeyframe,
  onCloseEditor,
  onBatchSetValue,
  onBatchSetEasing,
  onBatchDelete,
  playheadTime,
  onSeek,
  onMarqueeSelect,
  onMarqueeSelectAcrossLanes,
  onContextMenuKeyframe,
}: TimelineBodyProps): JSX.Element {
  const editorLane = isLaneKey(activeKeyframeLane) ? activeKeyframeLane : null;
  const editorIndex =
    activeKeyframeIndex !== null &&
    editorActiveSpec !== null &&
    activeKeyframeIndex >= 0 &&
    activeKeyframeIndex < editorActiveSpec.keyframes.length
      ? activeKeyframeIndex
      : null;

  // Across all active elements, has any keyframe at all? Used to decide
  // whether to show the "double-click to add" empty hint. We only need
  // to look at the primary spec — when multi-element and the primary is
  // empty but a secondary has keyframes, the diamonds visibly disprove
  // emptiness so we suppress the hint regardless.
  const showEmptyHint =
    primaryActiveSpec.keyframes.length === 0 && activeElementIds.length === 1;

  return (
    <div className={cn('relative flex-1 overflow-y-auto')}>
      <TimeRulerRow
        durationMs={primaryActiveSpec.durationMs}
        playheadTime={playheadTime}
        onSeek={onSeek}
        onMarqueeSelectAcrossLanes={onMarqueeSelectAcrossLanes}
      />
      {LANE_KEYS.map((laneKey) => (
        <PropertyLane
          key={laneKey}
          category={category}
          laneKey={laneKey}
          activeElementIds={activeElementIds}
          reader={reader}
          selectedElementId={
            editorLane === laneKey ? selectedElementId : null
          }
          selectedIndex={editorLane === laneKey ? editorIndex : null}
          isSelectedLane={editorLane === laneKey}
          onSelectKeyframe={(elementId, i, shiftKey) =>
            onSelectKeyframe(laneKey, elementId, i, shiftKey)
          }
          onMoveKeyframe={onMoveKeyframe}
          onMoveKeyframeStart={onMoveKeyframeStart}
          onMoveKeyframeEnd={onMoveKeyframeEnd}
          onAddKeyframe={onAddKeyframe}
          onMarqueeSelect={onMarqueeSelect}
          onContextMenuKeyframe={onContextMenuKeyframe}
        />
      ))}
      {activeKeyframes.length === 1 &&
        editorLane !== null &&
        editorIndex !== null &&
        editorActiveSpec && (
          <KeyframePropertyEditor
            elementId={editorElementId}
            spec={editorActiveSpec}
            laneKey={editorLane}
            index={editorIndex}
            onEdit={(kf) => onEditKeyframe(editorIndex, kf)}
            onDelete={() => onDeleteKeyframe(editorIndex)}
            onClose={onCloseEditor}
          />
        )}
      {activeKeyframes.length > 1 && (
        <BatchKeyframePropertyEditor
          activeKeyframes={activeKeyframes}
          reader={reader}
          category={category}
          onBatchSetValue={onBatchSetValue}
          onBatchSetEasing={onBatchSetEasing}
          onBatchDelete={onBatchDelete}
          onClose={onCloseEditor}
        />
      )}
      {showEmptyHint && (
        <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-xs text-text-tertiary">
          Double-click any lane to add your first keyframe.
        </div>
      )}
    </div>
  );
}

/**
 * TimeRuler wrapper that measures the shared track width the lanes use.
 * Kept here (not inside PropertyLane) so all lanes agree on the exact
 * pixel width and the ruler aligns with the lane tracks below it.
 */
interface TimeRulerRowProps {
  durationMs: number;
  playheadTime: number;
  onSeek: (time: number) => void;
  onMarqueeSelectAcrossLanes: (
    timeMin: number,
    timeMax: number,
    shiftKey: boolean,
  ) => void;
}

function TimeRulerRow({
  durationMs,
  playheadTime,
  onSeek,
  onMarqueeSelectAcrossLanes,
}: TimeRulerRowProps): JSX.Element {
  return (
    <div className="flex items-stretch border-b border-border bg-bg-secondary">
      <div className="flex-shrink-0 border-r border-border" style={{ width: 100 }} />
      <div className="relative flex-1">
        <FullWidthRuler
          durationMs={durationMs}
          playheadTime={playheadTime}
          onSeek={onSeek}
          onMarqueeSelectAcrossLanes={onMarqueeSelectAcrossLanes}
        />
      </div>
    </div>
  );
}

interface FullWidthRulerProps {
  durationMs: number;
  playheadTime: number;
  onSeek: (time: number) => void;
  onMarqueeSelectAcrossLanes: (
    timeMin: number,
    timeMax: number,
    shiftKey: boolean,
  ) => void;
}

function FullWidthRuler({
  durationMs,
  playheadTime,
  onSeek,
  onMarqueeSelectAcrossLanes,
}: FullWidthRulerProps): JSX.Element {
  const [width, setWidth] = useState(0);
  const ref = useMeasureRef(setWidth);
  return (
    <div ref={ref} className="relative w-full">
      <TimeRuler
        durationMs={durationMs}
        width={width}
        playheadTime={playheadTime}
        onSeek={onSeek}
        onMarqueeSelectAcrossLanes={onMarqueeSelectAcrossLanes}
      />
    </div>
  );
}

function useMeasureRef(
  setWidth: (n: number) => void,
): (el: HTMLDivElement | null) => void {
  return useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      const measure = (): void => setWidth(el.getBoundingClientRect().width);
      measure();
      const RO = (
        globalThis as unknown as { ResizeObserver?: typeof ResizeObserver }
      ).ResizeObserver;
      if (typeof RO !== 'function') return;
      const ro = new RO(() => measure());
      ro.observe(el);
      window.addEventListener('resize', measure);
    },
    [setWidth],
  );
}

// ======================================================================
// Empty state + helpers
// ======================================================================

function EmptyState({
  onSwitchToCustom,
}: {
  onSwitchToCustom: () => void;
}): JSX.Element {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <div className="text-sm font-medium text-text-primary">
        No custom timeline yet
      </div>
      <p className="max-w-md text-xs text-text-tertiary">
        This category is using a preset. Switch to custom keyframes to author
        a timeline from scratch — any preset settings you had will be discarded.
      </p>
      <button
        type="button"
        onClick={onSwitchToCustom}
        className="inline-flex items-center gap-1.5 rounded-md bg-accent-primary px-3 py-1.5 text-xs font-medium text-[color:var(--accent-on)] transition-colors hover:bg-accent-primary-hover"
        data-testid="timeline-switch-custom"
      >
        <Plus className="h-3 w-3" />
        Switch to custom keyframes
      </button>
    </div>
  );
}

// ======================================================================
// Category helpers (pure — exported for unit tests if we grow them).
// ======================================================================

/**
 * Write a (custom) spec back for a given category. Entrance / exit use
 * `setElementAnimation` (it replaces). Emphasis uses `setElementEmphasis`
 * because `setElementAnimation(EMPHASIS, ...)` APPENDS rather than
 * replaces — here we always treat the custom timeline as the single
 * emphasis entry.
 */
function writeCategorySpec(
  engine: DesignEngine,
  elementId: string,
  category: AnimationCategory,
  spec: AnimationSpec,
): void {
  if (category === AnimationCategory.EMPHASIS) {
    engine.setElementEmphasis(elementId, [spec]);
    return;
  }
  engine.setElementAnimation(elementId, category, spec);
}

/**
 * Session 6.4 Track C — silent sibling of `writeCategorySpec` used
 * during keyframe drags. Bypasses `scheduleCapture()` on every write
 * so the undo stack accrues one entry per drag gesture rather than
 * one per mousemove frame. The custom-spec-only shape matches the
 * Timeline Panel's author surface (we never drag presets).
 *
 * ENTRANCE / EXIT route through `setElementCustomAnimationSilent`
 * (replace semantics already); EMPHASIS routes through
 * `setElementEmphasisSilent` because `setElementAnimation(EMPHASIS, …)`
 * APPENDS. On mouseup, `pushAnimationHistory()` flushes ONE entry.
 */
function writeCategorySpecSilent(
  engine: DesignEngine,
  elementId: string,
  category: AnimationCategory,
  spec: CustomAnimationSpec,
): void {
  if (category === AnimationCategory.EMPHASIS) {
    engine.setElementEmphasisSilent(elementId, [spec]);
    return;
  }
  engine.setElementCustomAnimationSilent(elementId, category, spec);
}

function resolveElementName(engine: DesignEngine, elementId: string): string {
  const layers = engine.getLayerTree();
  const walk = (
    nodes: ReturnType<DesignEngine['getLayerTree']>,
  ): string | null => {
    for (const node of nodes) {
      if (node.id === elementId) return node.name;
      if (node.children && node.children.length > 0) {
        const found = walk(node.children);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(layers) ?? elementId;
}

function categoryLabel(category: AnimationCategory): string {
  switch (category) {
    case AnimationCategory.ENTRANCE:
      return 'Entrance';
    case AnimationCategory.EMPHASIS:
      return 'Emphasis';
    case AnimationCategory.EXIT:
      return 'Exit';
    default:
      return String(category);
  }
}

function isLaneKey(value: string | null): value is LaneKey {
  if (value === null) return false;
  return (LANE_KEYS as readonly string[]).includes(value);
}

/**
 * Session 6.9 Track A — three-way cycle order for the direction
 * toggle button. forward → reverse-from-current → reverse-from-end →
 * forward. Centralised so the keyboard shortcut, button click, and
 * any future dropdown all march through the same sequence.
 */
function nextDirection(current: TimelineDirection): TimelineDirection {
  switch (current) {
    case 'forward':
      return 'reverse-from-current';
    case 'reverse-from-current':
      return 'reverse-from-end';
    case 'reverse-from-end':
      return 'forward';
    default:
      return 'forward';
  }
}

function directionAriaLabel(current: TimelineDirection): string {
  switch (current) {
    case 'forward':
      return 'Playback direction: forward (click to switch to reverse from current)';
    case 'reverse-from-current':
      return 'Playback direction: reverse from current (click to switch to reverse from end)';
    case 'reverse-from-end':
      return 'Playback direction: reverse from end (click to switch to forward)';
    default:
      return 'Playback direction';
  }
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

/**
 * Session 6.7 Track A — keyboard handler gate. Returns true when the
 * event target is a form control or anything inside a contenteditable
 * region, so the global Ctrl+C / Ctrl+V / Delete bindings don't steal
 * keystrokes from in-panel inputs (time, value) or in-canvas text edits.
 */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLSelectElement) return true;
  if (target.isContentEditable) return true;
  // Climb the ancestor chain to catch focus inside a wrapped editable
  // (e.g. the design canvas swallows keys via a div with
  // `contenteditable="true"` further up the tree).
  let cursor: HTMLElement | null = target.parentElement;
  while (cursor) {
    if (cursor.isContentEditable) return true;
    cursor = cursor.parentElement;
  }
  return false;
}

/**
 * Narrow a clipboard `unknown` payload to the lane's expected runtime
 * shape. Returns null when the payload doesn't match — the caller skips
 * the entry rather than silently coercing nonsense.
 */
function narrowClipboardValue(
  lane: LaneKey,
  raw: unknown,
): LaneValue | null {
  const isNumberLane =
    lane === 'opacity' ||
    lane === 'translateX' ||
    lane === 'translateY' ||
    lane === 'rotate' ||
    lane === 'scale' ||
    lane === 'filterBlur';
  if (isNumberLane) {
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
  }
  if (lane === 'color') {
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  }
  // shadow
  if (typeof raw !== 'object' || raw === null) return null;
  const candidate = raw as { y?: unknown; blur?: unknown; color?: unknown };
  if (
    typeof candidate.y === 'number' &&
    Number.isFinite(candidate.y) &&
    typeof candidate.blur === 'number' &&
    Number.isFinite(candidate.blur) &&
    typeof candidate.color === 'string'
  ) {
    const shadow: ShadowValue = {
      y: candidate.y,
      blur: candidate.blur,
      color: candidate.color,
    };
    return shadow;
  }
  return null;
}
