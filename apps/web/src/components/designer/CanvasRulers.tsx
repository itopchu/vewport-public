'use client';

/**
 * Top + left pixel rulers for the design canvas. Two SVG strips
 * positioned absolute inside the scroll viewport, tracking:
 *
 *   - The engine's current pan + zoom (rulers stay aligned to the
 *     artboard origin as the user pans / zooms)
 *   - The current cursor position (a caret on each ruler marks
 *     where the cursor is in design space)
 *
 * Origin: ruler 0 lands at design (0,0) as projected to the visible
 * viewport via engine.designToScreen(0, 0).
 *
 * Under the viewportTransform zoom model the Fabric canvas DOM is
 * always pinned to the viewport's visible top-left, so design-space
 * (0,0)'s screen position is just pan-relative — no scrollLeft math
 * is needed (unlike the old canvas-resize model).
 *
 * `pointer-events: none` keeps clicks falling through to the canvas.
 */

import { useEffect, useMemo, useRef } from 'react';
import { useDesignEngine } from './DesignerEngineContext';

interface CanvasRulersProps {
  /** Canvas width in design-units (pixels at 1x zoom). */
  width: number;
  /** Canvas height in design-units. */
  height: number;
  /** Current zoom factor (drives tick step). */
  zoom: number;
  /** The scroll viewport (used for sizing + cursor tracking). */
  viewportRef: React.RefObject<HTMLDivElement | null>;
}

const RULER_THICKNESS = 24; // px — pinned strip height (top) / width (left)
const RULER_BG = 'var(--surface-2)';
const RULER_BORDER = 'var(--border-2)';
const TICK_COLOR = 'var(--text-3)';
const LABEL_COLOR = 'var(--text-2)';
const CARET_COLOR = 'var(--accent)';

/**
 * Pick a tick step (in canvas units) so that labels are spaced
 * 60–120 px apart on screen. Always a "nice number" so the labels
 * are easy to read.
 */
function pickTickStep(zoom: number): { major: number; minor: number } {
  const targetMajorPx = 80;
  const rawCanvasUnits = targetMajorPx / zoom;
  // Round to a 1/2/5×10^n ladder.
  const exp = Math.floor(Math.log10(rawCanvasUnits));
  const base = Math.pow(10, exp);
  const ratio = rawCanvasUnits / base;
  let majorMultiplier: number;
  if (ratio < 1.5) majorMultiplier = 1;
  else if (ratio < 3.5) majorMultiplier = 2;
  else if (ratio < 7.5) majorMultiplier = 5;
  else majorMultiplier = 10;
  const major = majorMultiplier * base;
  // 5 minor ticks per major.
  const minor = major / 5;
  return { major, minor };
}

export function CanvasRulers({
  width,
  height,
  zoom,
  viewportRef,
}: CanvasRulersProps): JSX.Element {
  const engine = useDesignEngine();
  const topRef = useRef<SVGSVGElement | null>(null);
  const leftRef = useRef<SVGSVGElement | null>(null);
  const caretTopRef = useRef<SVGLineElement | null>(null);
  const caretLeftRef = useRef<SVGLineElement | null>(null);
  const cursorReadoutRef = useRef<HTMLDivElement | null>(null);

  const { major, minor } = useMemo(() => pickTickStep(zoom), [zoom]);

  // Track viewport + engine pan and write to the SVG attributes
  // imperatively (per-event React state would queue too many renders
  // for a smooth 60-fps ruler).
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !engine) return;

    const draw = (): void => {
      const top = topRef.current;
      const left = leftRef.current;
      if (!top || !left) return;

      const visibleW = viewport.clientWidth;
      const visibleH = viewport.clientHeight;
      // Screen position of design (0,0) inside the canvas pane.
      const origin = engine.designToScreen(0, 0);
      const z = engine.getZoom();

      // Canvas-space coordinate visible at the ruler's left/top:
      // (0 − origin) / zoom. The ruler covers (visibleW − RULER_THICKNESS)
      // worth of horizontal space starting after the corner cap.
      const startCx = (RULER_THICKNESS - origin.x) / z;
      const endCx = (visibleW - origin.x) / z;
      const startCy = (RULER_THICKNESS - origin.y) / z;
      const endCy = (visibleH - origin.y) / z;

      drawAxis(top, caretTopRef.current, 'horizontal', startCx, endCx, origin.x, z, major, minor, visibleW - RULER_THICKNESS);
      drawAxis(left, caretLeftRef.current, 'vertical', startCy, endCy, origin.y, z, major, minor, visibleH - RULER_THICKNESS);
    };

    const onMove = (e: MouseEvent): void => {
      const top = topRef.current;
      const left = leftRef.current;
      const caretTop = caretTopRef.current;
      const caretLeft = caretLeftRef.current;
      const readout = cursorReadoutRef.current;
      if (!top || !left || !caretTop || !caretLeft) return;

      const rect = viewport.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;

      const caretX = localX - RULER_THICKNESS;
      const caretY = localY - RULER_THICKNESS;
      caretTop.setAttribute('x1', String(caretX));
      caretTop.setAttribute('x2', String(caretX));
      caretLeft.setAttribute('y1', String(caretY));
      caretLeft.setAttribute('y2', String(caretY));

      if (readout) {
        const d = engine.screenToDesign(localX, localY);
        const cx = Math.round(d.x);
        const cy = Math.round(d.y);
        const insideCanvas = cx >= 0 && cx <= width && cy >= 0 && cy <= height;
        readout.textContent = insideCanvas ? `${cx}, ${cy}` : '';
      }
    };

    draw();
    const onResize = (): void => draw();
    engine.on('zoom:changed', draw);
    engine.on('pan:changed', draw);
    engine.on('viewport:changed', draw);
    viewport.addEventListener('mousemove', onMove);
    window.addEventListener('resize', onResize);
    return () => {
      engine.off('zoom:changed', draw);
      engine.off('pan:changed', draw);
      engine.off('viewport:changed', draw);
      viewport.removeEventListener('mousemove', onMove);
      window.removeEventListener('resize', onResize);
    };
  }, [engine, zoom, major, minor, width, height, viewportRef]);

  return (
    <>
      {/* Top ruler */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-0 z-20 select-none"
        style={{
          left: RULER_THICKNESS,
          right: 0,
          height: RULER_THICKNESS,
          background: RULER_BG,
          borderBottom: `1px solid ${RULER_BORDER}`,
          fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, monospace)',
        }}
      >
        <svg
          ref={topRef}
          width="100%"
          height={RULER_THICKNESS}
          shapeRendering="crispEdges"
          style={{ display: 'block' }}
        >
          <line ref={caretTopRef} x1={-9999} x2={-9999} y1={0} y2={RULER_THICKNESS} stroke={CARET_COLOR} strokeWidth={1} />
        </svg>
      </div>

      {/* Left ruler */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-0 z-20 select-none"
        style={{
          top: RULER_THICKNESS,
          bottom: 0,
          width: RULER_THICKNESS,
          background: RULER_BG,
          borderRight: `1px solid ${RULER_BORDER}`,
          fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, monospace)',
        }}
      >
        <svg
          ref={leftRef}
          width={RULER_THICKNESS}
          height="100%"
          shapeRendering="crispEdges"
          style={{ display: 'block' }}
        >
          <line ref={caretLeftRef} y1={-9999} y2={-9999} x1={0} x2={RULER_THICKNESS} stroke={CARET_COLOR} strokeWidth={1} />
        </svg>
      </div>

      {/* Corner cap */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-0 top-0 z-30"
        style={{
          width: RULER_THICKNESS,
          height: RULER_THICKNESS,
          background: RULER_BG,
          borderRight: `1px solid ${RULER_BORDER}`,
          borderBottom: `1px solid ${RULER_BORDER}`,
        }}
      />

      {/* Cursor readout */}
      <div
        aria-hidden="true"
        ref={cursorReadoutRef}
        className="pointer-events-none absolute z-30 rounded-sm bg-[color:var(--surface-3)] px-1 font-mono text-2xs text-[color:var(--text-2)] empty:hidden"
        style={{
          left: RULER_THICKNESS + 4,
          top: 4,
        }}
      />
    </>
  );
}

/**
 * Imperatively populate one axis with tick lines + labels.
 * Called from the useEffect above on every scroll/zoom/resize.
 */
function drawAxis(
  svg: SVGSVGElement,
  caret: SVGLineElement | null,
  axis: 'horizontal' | 'vertical',
  startCanvas: number,
  endCanvas: number,
  originPx: number,
  zoom: number,
  major: number,
  minor: number,
  visibleSizePx: number,
): void {
  // Wipe every child except the caret (kept across redraws so the
  // cursor mark doesn't flicker).
  const children = Array.from(svg.childNodes);
  for (const child of children) {
    if (child !== caret) svg.removeChild(child);
  }

  // Round bounds outward to the nearest minor tick.
  const firstTick = Math.floor(startCanvas / minor) * minor;
  const lastTick = Math.ceil(endCanvas / minor) * minor;

  const ns = 'http://www.w3.org/2000/svg';
  for (let cx = firstTick; cx <= lastTick; cx += minor) {
    if (cx < startCanvas - minor || cx > endCanvas + minor) continue;
    const isMajor = Math.abs(((cx % major) + major) % major) < 0.0001;
    const tickLen = isMajor ? RULER_THICKNESS - 6 : RULER_THICKNESS - 14;

    // Position in screen px relative to the ruler SVG (which is
    // inset by RULER_THICKNESS — the corner cap). cx * zoom + originPx
    // gives the position in canvas-pane space; subtract RULER_THICKNESS
    // to land it in SVG-local coords.
    const screenPx = cx * zoom + originPx - RULER_THICKNESS;
    if (screenPx < -2 || screenPx > visibleSizePx + 2) continue;

    const tick = document.createElementNS(ns, 'line');
    if (axis === 'horizontal') {
      tick.setAttribute('x1', String(screenPx));
      tick.setAttribute('x2', String(screenPx));
      tick.setAttribute('y1', String(RULER_THICKNESS));
      tick.setAttribute('y2', String(RULER_THICKNESS - tickLen));
    } else {
      tick.setAttribute('y1', String(screenPx));
      tick.setAttribute('y2', String(screenPx));
      tick.setAttribute('x1', String(RULER_THICKNESS));
      tick.setAttribute('x2', String(RULER_THICKNESS - tickLen));
    }
    tick.setAttribute('stroke', TICK_COLOR);
    tick.setAttribute('stroke-width', '1');
    svg.insertBefore(tick, caret);

    if (isMajor) {
      const label = document.createElementNS(ns, 'text');
      label.setAttribute('fill', LABEL_COLOR);
      label.setAttribute('font-size', '9');
      label.setAttribute('font-family', 'inherit');
      label.textContent = String(Math.round(cx));
      if (axis === 'horizontal') {
        label.setAttribute('x', String(screenPx + 2));
        label.setAttribute('y', '9');
        label.setAttribute('text-anchor', 'start');
      } else {
        label.setAttribute('x', '0');
        label.setAttribute('y', '0');
        label.setAttribute('text-anchor', 'middle');
        label.setAttribute('dominant-baseline', 'central');
        label.setAttribute(
          'transform',
          `translate(11 ${screenPx}) rotate(-90)`,
        );
      }
      svg.insertBefore(label, caret);
    }
  }
}
