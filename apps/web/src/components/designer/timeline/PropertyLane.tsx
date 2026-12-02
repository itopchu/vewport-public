'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AnimationCategory } from '@vewport/shared-types';
import { KeyframeHandle } from './KeyframeHandle';
import {
  LANE_META,
  collectKeyframesForLane,
  type KeyframeRenderEntry,
  type LaneKey,
  type SpecReader,
} from './utils';
import type { KeyframeRef } from '@/stores/designerStore';
import { cn } from '@/lib/utils';

/**
 * Distance (in CSS pixels) the mouse must travel between mousedown
 * and mouseup before we treat the gesture as a marquee drag rather
 * than a plain background click. Below the threshold we fall back to
 * the existing "click to clear selection" path so the user's muscle
 * memory from 6.4-6.7 still works.
 *
 * Exported so `TimeRuler` (Session 6.9 Track A) can reuse the same
 * threshold for its own marquee-vs-seek decision and the two surfaces
 * stay in lock-step.
 */
export const MARQUEE_THRESHOLD_PX = 4;

interface MarqueeState {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  shiftKey: boolean;
}

/**
 * One horizontal row in the timeline grid: a fixed-width lane label on
 * the left plus a flex-1 keyframe track on the right.
 *
 * Single-element mode (`activeElementIds.length === 1`):
 *   - Renders the active element's keyframes with the default
 *     `--accent-primary` diamond fill — pixel-identical to 6.4.
 *
 * Multi-element mode (Session 6.5 Track B, `activeElementIds.length > 1`):
 *   - Flattens every selected element's keyframes via
 *     `collectKeyframesForLane` and tints each diamond with the
 *     element's palette colour. Two elements with a keyframe at the
 *     same time render as two stacked diamonds — clickable
 *     individually because each carries its own `elementId` and
 *     `kfIndex`.
 */
interface PropertyLaneProps {
  category: AnimationCategory;
  laneKey: LaneKey;
  activeElementIds: readonly string[];
  reader: SpecReader;
  /**
   * The element id of the currently-selected keyframe (for highlighting).
   * `null` when no keyframe on this lane is selected.
   */
  selectedElementId: string | null;
  selectedIndex: number | null;
  isSelectedLane: boolean;
  /**
   * Fired when a keyframe diamond is clicked. The third argument
   * surfaces `event.shiftKey` so the panel can extend or toggle the
   * multi-selection (Session 6.6 Track A) instead of replacing it.
   */
  onSelectKeyframe: (
    elementId: string,
    index: number,
    shiftKey: boolean,
  ) => void;
  onMoveKeyframe: (elementId: string, index: number, newTime: number) => void;
  onAddKeyframe: (time: number) => void;
  /**
   * Click on the empty lane background (not a handle). Used by the
   * panel to clear the keyframe selection — matches the standard
   * desktop convention of "click empty area to deselect".
   */
  onLaneBackgroundClick?: () => void;
  /**
   * Session 6.4 Track C — forwarded to every `KeyframeHandle`. Fired on
   * mousedown so the parent can snapshot a "before" spec before the
   * drag starts silently mutating the animation.
   */
  onMoveKeyframeStart?: (elementId: string, index: number) => void;
  /**
   * Session 6.4 Track C — fired on mouseup so the parent can commit a
   * single history entry covering the whole drag.
   */
  onMoveKeyframeEnd?: (elementId: string, index: number) => void;
  /**
   * Session 6.8 Track A — fired when a marquee drag inside the lane
   * track lifts. `refs` carries every keyframe whose time falls within
   * the marquee's horizontal span (vertical extent is ignored — the
   * lane is one row tall, so any vertical drag from inside the lane
   * still corresponds to "this lane's keyframes"). `shiftKey` mirrors
   * the mouseup event so the panel can choose between APPEND
   * (shift-held) and REPLACE.
   */
  onMarqueeSelect?: (
    refs: ReadonlyArray<KeyframeRef>,
    shiftKey: boolean,
  ) => void;
  /**
   * Session 6.8 Track A — surfaced from each `KeyframeHandle`'s
   * `onContextMenu`. The lane just forwards; the panel decides
   * whether to fold the diamond into the active selection and what
   * to anchor the menu to.
   */
  onContextMenuKeyframe?: (
    elementId: string,
    laneKey: LaneKey,
    index: number,
    anchor: { x: number; y: number },
  ) => void;
}

const LANE_HEIGHT = 28;
const LABEL_WIDTH = 100;

export function PropertyLane({
  category,
  laneKey,
  activeElementIds,
  reader,
  selectedElementId,
  selectedIndex,
  isSelectedLane,
  onSelectKeyframe,
  onMoveKeyframe,
  onAddKeyframe,
  onLaneBackgroundClick,
  onMoveKeyframeStart,
  onMoveKeyframeEnd,
  onMarqueeSelect,
  onContextMenuKeyframe,
}: PropertyLaneProps): JSX.Element {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const bgMenuRef = useRef<HTMLDivElement | null>(null);
  const [trackWidth, setTrackWidth] = useState(0);
  const [trackLeftPx, setTrackLeftPx] = useState(0);
  // Marquee gesture state. `null` whenever there's no active drag —
  // gates the selection-rect render and the window mouseup listener.
  const [marquee, setMarquee] = useState<MarqueeState | null>(null);
  // Mirror the latest marquee in a ref so the window-attached
  // mousemove/mouseup closures always see the freshest start/end
  // coordinates without re-binding on every drag tick.
  const marqueeRef = useRef<MarqueeState | null>(null);

  // ----------------------------------------------------------------
  // Session 6.9 Track A — right-click-on-lane-background insert menu.
  //
  // Right-clicking the empty lane track surfaces a tiny single-item
  // floating menu ("Insert keyframe here") anchored at the cursor.
  // The menu is gated on the click landing on the empty track (or any
  // non-handle descendant of it); right-clicks that originate on a
  // KeyframeHandle defer to the existing handle-context-menu path
  // wired through `onContextMenuKeyframe`. State is local to the lane
  // because there's at most one lane-bg menu at a time and the lane
  // owns the time-conversion needed to compute the insertion point.
  // ----------------------------------------------------------------
  const [bgMenu, setBgMenu] = useState<
    { x: number; y: number; time: number } | null
  >(null);

  // Observe the flex-1 track so handles can position by px. jsdom
  // doesn't implement ResizeObserver, so we fall back to a one-shot
  // measurement after mount for test environments.
  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const measure = (): void => {
      const rect = el.getBoundingClientRect();
      setTrackWidth(rect.width);
      setTrackLeftPx(rect.left);
    };
    measure();
    const RO = (
      globalThis as unknown as { ResizeObserver?: typeof ResizeObserver }
    ).ResizeObserver;
    if (typeof RO !== 'function') return;
    const ro = new RO(() => measure());
    ro.observe(el);
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, []);

  const onDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (trackWidth <= 0) return;
      const relX = e.clientX - trackLeftPx;
      let frac = relX / trackWidth;
      if (!Number.isFinite(frac)) frac = 0;
      if (frac < 0) frac = 0;
      if (frac > 1) frac = 1;
      onAddKeyframe(frac);
    },
    [onAddKeyframe, trackLeftPx, trackWidth],
  );

  const isMulti = activeElementIds.length > 1;

  const entries: KeyframeRenderEntry[] = useMemo(
    () => collectKeyframesForLane(category, laneKey, activeElementIds, reader),
    [category, laneKey, activeElementIds, reader],
  );

  const handleMove = useCallback(
    (elementId: string, index: number) =>
      (newTime: number): void => {
        onMoveKeyframe(elementId, index, newTime);
      },
    [onMoveKeyframe],
  );

  // ----------------------------------------------------------------
  // Session 6.8 Track A — marquee-select.
  //
  // Mousedown on the lane track BACKGROUND starts a tentative
  // marquee. We don't render the rectangle until the cursor has
  // travelled `MARQUEE_THRESHOLD_PX` from the start point, so a
  // simple click on the background still routes to
  // `onLaneBackgroundClick`. KeyframeHandle's mousedown calls
  // `e.stopPropagation()` (so we never start a marquee on a diamond
  // press) and the marquee's window-level mousemove/mouseup pair is
  // bound at mousedown time and torn down on mouseup.
  // ----------------------------------------------------------------
  const handleTrackMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>): void => {
      if (e.button !== 0) return;
      if (e.detail >= 2) return; // double-click → onAddKeyframe handles it
      const track = trackRef.current;
      if (!track) return;
      const rect = track.getBoundingClientRect();
      const startX = e.clientX - rect.left;
      const startY = e.clientY - rect.top;
      const initial: MarqueeState = {
        startX,
        startY,
        endX: startX,
        endY: startY,
        shiftKey: e.shiftKey === true,
      };
      marqueeRef.current = initial;
      setMarquee(initial);

      const moveHandler = (ev: MouseEvent): void => {
        const liveTrack = trackRef.current;
        if (!liveTrack) return;
        const liveRect = liveTrack.getBoundingClientRect();
        const next: MarqueeState = {
          startX,
          startY,
          endX: ev.clientX - liveRect.left,
          endY: ev.clientY - liveRect.top,
          shiftKey: marqueeRef.current?.shiftKey === true,
        };
        marqueeRef.current = next;
        setMarquee(next);
      };

      const upHandler = (ev: MouseEvent): void => {
        window.removeEventListener('mousemove', moveHandler);
        window.removeEventListener('mouseup', upHandler);
        const final = marqueeRef.current;
        marqueeRef.current = null;
        setMarquee(null);
        if (!final) return;

        const dx = final.endX - final.startX;
        const dy = final.endY - final.startY;
        const distance = Math.sqrt(dx * dx + dy * dy);
        const shiftKey = ev.shiftKey === true;

        if (distance <= MARQUEE_THRESHOLD_PX) {
          // Treat as a plain background click — preserve the 6.4-6.7
          // "click empty lane to clear selection" affordance.
          if (onLaneBackgroundClick) onLaneBackgroundClick();
          return;
        }

        if (trackWidth <= 0) return;
        const minPx = Math.min(final.startX, final.endX);
        const maxPx = Math.max(final.startX, final.endX);
        let minTime = minPx / trackWidth;
        let maxTime = maxPx / trackWidth;
        if (!Number.isFinite(minTime)) minTime = 0;
        if (!Number.isFinite(maxTime)) maxTime = 0;
        if (minTime < 0) minTime = 0;
        if (maxTime > 1) maxTime = 1;

        const refs: KeyframeRef[] = [];
        for (const entry of entries) {
          if (entry.time >= minTime && entry.time <= maxTime) {
            refs.push({
              elementId: entry.elementId,
              lane: laneKey,
              index: entry.kfIndex,
            });
          }
        }
        if (onMarqueeSelect) onMarqueeSelect(refs, shiftKey);
      };

      window.addEventListener('mousemove', moveHandler);
      window.addEventListener('mouseup', upHandler);
    },
    [
      entries,
      laneKey,
      onLaneBackgroundClick,
      onMarqueeSelect,
      trackWidth,
    ],
  );

  // Cleanup safety: if the component unmounts mid-drag, drop the
  // ref-held marquee state so a stale closure can't fire later.
  useLayoutEffect(() => {
    return () => {
      marqueeRef.current = null;
    };
  }, []);

  // Lane-bg right-click handler. Computes the time-fraction under the
  // cursor and opens the floating insert menu. Right-clicks that
  // originate inside (or on) a KeyframeHandle button are ignored
  // here so the existing handle-context-menu path remains the single
  // surface for diamond right-clicks.
  const handleTrackContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>): void => {
      if (
        e.target instanceof HTMLElement &&
        e.target.closest('[data-testid^="kf-handle-"]')
      ) {
        return;
      }
      e.preventDefault();
      if (trackWidth <= 0) return;
      const relX = e.clientX - trackLeftPx;
      let frac = relX / trackWidth;
      if (!Number.isFinite(frac)) frac = 0;
      if (frac < 0) frac = 0;
      if (frac > 1) frac = 1;
      setBgMenu({ x: e.clientX, y: e.clientY, time: frac });
    },
    [trackLeftPx, trackWidth],
  );

  const closeBgMenu = useCallback((): void => {
    setBgMenu(null);
  }, []);

  const handleBgMenuInsert = useCallback((): void => {
    if (bgMenu === null) return;
    onAddKeyframe(bgMenu.time);
    setBgMenu(null);
  }, [bgMenu, onAddKeyframe]);

  // Outside-click + Esc dismiss for the lane-bg insert menu. Mirrors
  // the dismiss model used by `KeyframeContextMenu`: `mousedown` (so
  // the menu closes BEFORE the underlying click handler fires) plus a
  // window-level keydown for Esc. Both listeners are torn down on
  // unmount and whenever the menu closes via a different code path.
  useLayoutEffect(() => {
    if (bgMenu === null) return;
    const handleMouseDown = (event: MouseEvent): void => {
      const root = bgMenuRef.current;
      if (!root) return;
      if (event.target instanceof Node && root.contains(event.target)) return;
      setBgMenu(null);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setBgMenu(null);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [bgMenu]);

  return (
    <div
      data-testid={'lane-' + laneKey}
      className="flex items-stretch border-b border-border/50"
      style={{ height: LANE_HEIGHT }}
    >
      <div
        className={cn(
          'flex flex-shrink-0 items-center border-r border-border bg-bg-tertiary px-2 text-2xs',
          isSelectedLane ? 'text-text-primary' : 'text-text-secondary',
        )}
        style={{ width: LABEL_WIDTH }}
      >
        {LANE_META[laneKey].label}
      </div>
      <div
        ref={trackRef}
        className="relative flex-1 cursor-copy bg-bg-primary"
        onMouseDown={handleTrackMouseDown}
        onDoubleClick={onDoubleClick}
        onContextMenu={handleTrackContextMenu}
        title="Double-click to add a keyframe"
      >
        <div
          className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-border/40"
          aria-hidden="true"
        />
        {entries.map((entry) => {
          const isSelected =
            isSelectedLane &&
            selectedElementId !== null &&
            selectedIndex !== null &&
            selectedElementId === entry.elementId &&
            selectedIndex === entry.kfIndex;
          // Stable per-(element,index) react key so re-orders don't
          // remount handles unnecessarily.
          const key = entry.elementId + '#' + entry.kfIndex;
          return (
            <KeyframeHandle
              key={key}
              time={entry.time}
              laneKey={laneKey}
              index={entry.kfIndex}
              elementId={entry.elementId}
              selected={isSelected}
              containerWidth={trackWidth}
              containerLeftPx={trackLeftPx}
              color={isMulti ? entry.color : undefined}
              onSelect={(eId, i, e) =>
                onSelectKeyframe(eId, i, e.shiftKey === true)
              }
              onMove={handleMove(entry.elementId, entry.kfIndex)}
              onMoveStart={onMoveKeyframeStart}
              onMoveEnd={onMoveKeyframeEnd}
              onContextMenu={
                onContextMenuKeyframe
                  ? (eId, i, anchor) =>
                      onContextMenuKeyframe(eId, laneKey, i, anchor)
                  : undefined
              }
            />
          );
        })}
        {marquee !== null &&
          (() => {
            const dx = marquee.endX - marquee.startX;
            const dy = marquee.endY - marquee.startY;
            if (Math.sqrt(dx * dx + dy * dy) <= MARQUEE_THRESHOLD_PX) {
              return null;
            }
            const left = Math.min(marquee.startX, marquee.endX);
            const top = Math.min(marquee.startY, marquee.endY);
            const width = Math.abs(dx);
            const height = Math.abs(dy);
            const rectStyle: React.CSSProperties = {
              position: 'absolute',
              left,
              top,
              width,
              height,
              border: '1px dashed rgb(38, 95, 224)',
              backgroundColor: 'rgba(38, 95, 224, 0.08)',
              pointerEvents: 'none',
            };
            return (
              <div
                data-testid={'lane-marquee-' + laneKey}
                style={rectStyle}
                aria-hidden="true"
              />
            );
          })()}
      </div>
      {bgMenu !== null && (
        <div
          ref={bgMenuRef}
          data-testid={'lane-bg-menu-' + laneKey}
          role="menu"
          aria-label="Lane background actions"
          style={{
            position: 'fixed',
            left: bgMenu.x,
            top: bgMenu.y,
            zIndex: 60,
            minWidth: 180,
          }}
          className="rounded-md border border-border bg-bg-secondary py-1 text-xs text-text-primary shadow-lg"
          // Block right-clicks inside the menu so the browser default
          // context menu doesn't immediately replace ours.
          onContextMenu={(ev) => ev.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            data-testid="lane-bg-insert"
            onClick={handleBgMenuInsert}
            onKeyDown={(ev) => {
              if (ev.key === 'Escape') {
                ev.preventDefault();
                closeBgMenu();
              }
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-bg-tertiary"
          >
            Insert keyframe here
          </button>
        </div>
      )}
    </div>
  );
}
