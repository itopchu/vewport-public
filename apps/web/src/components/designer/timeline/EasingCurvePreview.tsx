import type { AnimationEasing } from '@vewport/shared-types';
import { cn } from '@/lib/utils';

/**
 * Cubic-bezier control points the four CSS easing keywords map to.
 * Sourced from the W3C CSS Easing Functions spec — `linear` is rendered
 * as a straight diagonal rather than a degenerate bezier so the curve
 * visually distinguishes from a flat constant value.
 */
const EASING_CONTROL_POINTS: Record<
  AnimationEasing,
  { x1: number; y1: number; x2: number; y2: number }
> = {
  linear: { x1: 0, y1: 0, x2: 1, y2: 1 },
  'ease-in': { x1: 0.42, y1: 0, x2: 1, y2: 1 },
  'ease-out': { x1: 0, y1: 0, x2: 0.58, y2: 1 },
  'ease-in-out': { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
};

const SVG_WIDTH = 40;
const SVG_HEIGHT = 24;

interface EasingCurvePreviewProps {
  easing: AnimationEasing;
  className?: string;
}

/**
 * Pure-SVG inline preview of an easing curve. Renders a 40×24 box that
 * visually distinguishes each `AnimationEasing` keyword next to its
 * dropdown selection.
 *
 * The Y axis is flipped (SVG Y grows down, animation progress grows
 * up): control point `(x, y=0)` lives at the bottom-left corner, and
 * `(x, y=1)` lives at the top-right corner. The path always starts at
 * `M0,24` (bottom-left) and ends at `40,0` (top-right).
 *
 * No effects, no JS state — the component renders deterministically
 * from props and works in static / no-JS environments.
 */
export function EasingCurvePreview({
  easing,
  className,
}: EasingCurvePreviewProps): JSX.Element {
  const { x1, y1, x2, y2 } = EASING_CONTROL_POINTS[easing];
  const cx1 = x1 * SVG_WIDTH;
  const cy1 = (1 - y1) * SVG_HEIGHT;
  const cx2 = x2 * SVG_WIDTH;
  const cy2 = (1 - y2) * SVG_HEIGHT;
  const d =
    'M0,' +
    SVG_HEIGHT +
    ' C' +
    cx1 +
    ',' +
    cy1 +
    ' ' +
    cx2 +
    ',' +
    cy2 +
    ' ' +
    SVG_WIDTH +
    ',0';

  return (
    <svg
      data-testid="easing-curve-preview"
      data-easing={easing}
      width={SVG_WIDTH}
      height={SVG_HEIGHT}
      viewBox={'0 0 ' + SVG_WIDTH + ' ' + SVG_HEIGHT}
      className={cn('shrink-0 text-text-secondary', className)}
      role="img"
      aria-label={'Easing curve: ' + easing}
    >
      <rect
        x="0.5"
        y="0.5"
        width={SVG_WIDTH - 1}
        height={SVG_HEIGHT - 1}
        fill="transparent"
        stroke="rgba(255,255,255,0.1)"
        strokeWidth="0.5"
      />
      <path
        d={d}
        stroke="currentColor"
        strokeWidth="1.5"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  );
}
