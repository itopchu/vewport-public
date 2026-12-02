'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import type { LaneKey } from './utils';

/**
 * A draggable diamond representing a single keyframe inside a property
 * lane. Rendered absolute-positioned; `containerWidth` and `time` drive
 * the left offset.
 *
 * Drag model: mousedown on the button registers a window-level
 * mousemove/mouseup pair. Using mouse events keeps behaviour identical
 * in jsdom (no synthetic PointerEvent support) and in real browsers.
 *
 * Session 6.5 Track B — added `elementId` (required, propagated to
 * `onSelect` / `onMoveStart` / `onMoveEnd` so multi-element grids can
 * route keyframe writes to the correct element's spec) and `color`
 * (optional override for the diamond fill — the multi-element legend
 * uses this to colour-code each element's diamonds).
 */
interface KeyframeHandleProps {
  time: number;
  laneKey: LaneKey;
  index: number;
  /**
   * Owning element's engine id. Forwarded to `onSelect` / `onMoveStart`
   * / `onMoveEnd` so the parent can target the correct element's spec
   * when the lane renders a flattened union of multiple elements'
   * keyframes (Session 6.5 Track B).
   */
  elementId: string;
  selected: boolean;
  containerWidth: number;
  containerLeftPx: number;
  /**
   * Optional fill colour for the diamond. When provided the handle
   * renders the diamond with this colour both selected and idle (idle
   * uses a translucent variant). When `undefined` the handle falls
   * back to the existing `--accent-primary` token — preserves the
   * 6.4 single-element visual pixel-for-pixel.
   */
  color?: string;
  /**
   * Fired on a non-drag mousedown / click. Carries the raw mouse event
   * so the caller (PropertyLane) can branch on `shiftKey` to extend or
   * replace the multi-keyframe selection (Session 6.6 Track A).
   */
  onSelect: (
    elementId: string,
    index: number,
    event: React.MouseEvent,
  ) => void;
  onMove: (newTime: number) => void;
  /**
   * Session 6.4 Track C — fired once at mousedown so the parent can
   * snapshot its pre-drag spec. Optional so callers that don't care
   * about drag-granular history (e.g. keyboard-only flows) can skip it.
   */
  onMoveStart?: (elementId: string, index: number) => void;
  /**
   * Session 6.4 Track C — fired once at mouseup so the parent can
   * commit a single history entry for the whole drag. Optional.
   */
  onMoveEnd?: (elementId: string, index: number) => void;
  /**
   * Session 6.8 Track A — fired on right-click of the diamond. The
   * parent opens a context menu anchored at the supplied client
   * coordinates and (if needed) ensures this keyframe is part of
   * `activeKeyframes` before populating the menu's selection target.
   * Optional so existing call sites that don't need a context menu
   * (e.g. unit tests, legacy lanes) can omit it.
   */
  onContextMenu?: (
    elementId: string,
    index: number,
    anchor: { x: number; y: number },
  ) => void;
}

const HANDLE_SIZE = 12;

export function KeyframeHandle({
  time,
  laneKey,
  index,
  elementId,
  selected,
  containerWidth,
  containerLeftPx,
  color,
  onSelect,
  onMove,
  onMoveStart,
  onMoveEnd,
  onContextMenu,
}: KeyframeHandleProps): JSX.Element {
  const draggingRef = useRef(false);
  const widthRef = useRef(containerWidth);
  const leftRef = useRef(containerLeftPx);
  const onMoveRef = useRef(onMove);
  const onMoveEndRef = useRef(onMoveEnd);
  const [isDragging, setDragging] = useState(false);

  useEffect(() => {
    widthRef.current = containerWidth;
  }, [containerWidth]);
  useEffect(() => {
    leftRef.current = containerLeftPx;
  }, [containerLeftPx]);
  useEffect(() => {
    onMoveRef.current = onMove;
  }, [onMove]);
  useEffect(() => {
    onMoveEndRef.current = onMoveEnd;
  }, [onMoveEnd]);

  const left = Math.round(time * containerWidth - HANDLE_SIZE / 2);

  const onMouseDown = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      onSelect(elementId, index, e);
      // Session 6.4 Track C — signal drag-start so the parent captures
      // a "before" spec BEFORE the first mousemove fires a silent write.
      if (onMoveStart) onMoveStart(elementId, index);
      draggingRef.current = true;
      setDragging(true);

      const moveHandler = (ev: MouseEvent): void => {
        if (!draggingRef.current) return;
        const width = widthRef.current;
        if (width <= 0) return;
        const relX = ev.clientX - leftRef.current;
        let frac = relX / width;
        if (!Number.isFinite(frac)) frac = 0;
        if (frac < 0) frac = 0;
        if (frac > 1) frac = 1;
        onMoveRef.current(frac);
      };
      const upHandler = (): void => {
        draggingRef.current = false;
        setDragging(false);
        window.removeEventListener('mousemove', moveHandler);
        window.removeEventListener('mouseup', upHandler);
        // Session 6.4 Track C — commit ONE history entry for the drag.
        // Ref'd so we always read the latest handler even if it was
        // swapped in while the drag was active.
        const endFn = onMoveEndRef.current;
        if (endFn) endFn(elementId, index);
      };
      window.addEventListener('mousemove', moveHandler);
      window.addEventListener('mouseup', upHandler);
    },
    [elementId, index, onSelect, onMoveStart],
  );

  // Defensive: if the component unmounts mid-drag, reset the flag so we
  // don't receive stale move events elsewhere.
  useEffect(() => {
    return () => {
      draggingRef.current = false;
    };
  }, []);

  // When `color` is supplied (multi-element mode) we drive the fill via
  // inline style so each element's diamond is uniquely tinted. Selected
  // diamonds render full-opacity; idle diamonds render a hollow version
  // with the palette colour as the border. When `color` is undefined we
  // keep the 6.4 single-element visual exactly via the accent classes.
  const useInlineColor = typeof color === 'string' && color.length > 0;
  const inlineStyle: React.CSSProperties = {
    left,
    width: HANDLE_SIZE,
    height: HANDLE_SIZE,
    marginTop: -HANDLE_SIZE / 2,
  };
  if (useInlineColor) {
    inlineStyle.backgroundColor = selected ? color : 'transparent';
    inlineStyle.borderColor = color;
  }

  return (
    <button
      type="button"
      data-testid={'kf-handle-' + laneKey + '-' + index}
      data-element-id={elementId}
      data-keyframe-color={useInlineColor ? color : undefined}
      aria-label={'Keyframe ' + laneKey + ' at ' + Math.round(time * 100) + '%'}
      onMouseDown={onMouseDown}
      onClick={(e) => {
        // If mousedown didn't catch (e.g. keyboard activation), still
        // fire onSelect so keyboard users can focus + pick a keyframe.
        if (!draggingRef.current) onSelect(elementId, index, e);
        e.stopPropagation();
      }}
      onContextMenu={(e) => {
        // Session 6.8 Track A — surface the right-click to the parent
        // so it can open the keyframe context menu at the cursor.
        // preventDefault suppresses the browser's native menu;
        // stopPropagation keeps the lane track's handlers (clear
        // selection / marquee) from also firing.
        e.preventDefault();
        e.stopPropagation();
        if (onContextMenu) {
          onContextMenu(elementId, index, { x: e.clientX, y: e.clientY });
        }
      }}
      className={cn(
        'absolute top-1/2 block cursor-grab touch-none border transition-colors',
        'rotate-45',
        isDragging ? 'cursor-grabbing' : '',
        useInlineColor
          ? selected
            ? 'ring-2 ring-offset-0'
            : 'hover:opacity-80'
          : selected
            ? 'border-accent-primary bg-accent-primary ring-2 ring-accent-primary/40'
            : 'border-accent-primary bg-bg-primary hover:bg-accent-primary-muted/40',
      )}
      style={inlineStyle}
    />
  );
}
