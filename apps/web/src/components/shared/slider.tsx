'use client';

import {
  useEffect,
  useId,
  useState,
  type ChangeEvent,
  type CSSProperties,
} from 'react';
import { Input } from '@/components/shared/input';
import { cn } from '@/lib/utils';

export interface SliderProps {
  /** Accessible name for the control (range + numeric companion). */
  label: string;
  value: number;
  /** Fired live while dragging the range and on numeric commit. */
  onCommit: (value: number) => void;
  min: number;
  max: number;
  /** Range granularity. Defaults to `snap` when set, else 1. */
  step?: number;
  /**
   * When set, every committed value is rounded to the nearest multiple
   * of `snap` (e.g. `snap={90}` for rotation quarter-turns). The numeric
   * companion is snapped too, so the slider and field never disagree.
   */
  snap?: number;
  /** Unit shown after the numeric field and end labels (e.g. "°", "%"). */
  suffix?: string;
  disabled?: boolean;
  /**
   * Multi-select with disagreeing values: the range sits at the midpoint
   * and the numeric field shows a "Mixed" placeholder. A user edit still
   * fans out through `onCommit`.
   */
  isMixed?: boolean;
  'data-testid'?: string;
}

const accentStyle: CSSProperties = { accentColor: 'var(--accent-primary)' };

function clampSnap(
  raw: number,
  min: number,
  max: number,
  snap?: number,
): number {
  let v = raw;
  if (typeof snap === 'number' && snap > 0) v = Math.round(v / snap) * snap;
  if (v < min) v = min;
  if (v > max) v = max;
  return v;
}

/**
 * Slider with an always-visible numeric companion and labelled track
 * ends. Replaces bare `<input type="range">`/number fields in the
 * properties panel — the design audit (§1) flagged the old "sliding bar"
 * as having no endpoint/value affordance. The range gives coarse drag
 * feedback (live), the field gives exact entry, and `snap` supports
 * common increments like rotation 90°.
 */
export function Slider({
  label,
  value,
  onCommit,
  min,
  max,
  step,
  snap,
  suffix,
  disabled,
  isMixed = false,
  'data-testid': testId,
}: SliderProps): JSX.Element {
  const endsId = useId();
  const effectiveStep = step ?? (snap && snap > 0 ? snap : 1);
  const [text, setText] = useState(() => (isMixed ? '' : String(value)));

  useEffect(() => {
    setText(isMixed ? '' : String(value));
  }, [value, isMixed]);

  const rangeValue = isMixed ? (min + max) / 2 : value;

  const commitNumber = (raw: string): void => {
    if (raw === '') {
      if (isMixed) return;
      setText(String(value));
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setText(isMixed ? '' : String(value));
      return;
    }
    const next = clampSnap(parsed, min, max, snap);
    setText(String(next));
    if (isMixed || next !== value) onCommit(next);
  };

  const onRange = (e: ChangeEvent<HTMLInputElement>): void => {
    const next = clampSnap(Number(e.target.value), min, max, snap);
    setText(String(next));
    if (isMixed || next !== value) onCommit(next);
  };

  return (
    <div className="flex items-center gap-2" data-testid={testId}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <input
          type="range"
          aria-label={label}
          aria-describedby={endsId}
          aria-valuetext={`${isMixed ? 'Mixed' : value}${suffix ?? ''}`}
          value={rangeValue}
          min={min}
          max={max}
          step={effectiveStep}
          disabled={disabled}
          onChange={onRange}
          style={accentStyle}
          className={cn(
            'h-1.5 w-full cursor-pointer appearance-none rounded-full bg-bg-tertiary',
            // Touch floor (MOBILE.md §3). A 6px-tall range input is nearly
            // ungrabbable on touch, but growing the element would thicken the
            // visible track. `bg-clip-content` keeps the paint inside the 6px
            // content box while the element itself becomes 44px tall, so the
            // grab area grows and the track looks identical.
            // 44px − 6px track = 38px of padding, 19px (1.1875rem) per side.
            'max-lg:h-11 max-lg:bg-clip-content max-lg:py-[1.1875rem]',
            'outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted',
            'disabled:cursor-not-allowed disabled:opacity-50',
          )}
        />
        <div
          id={endsId}
          aria-hidden="true"
          className="flex justify-between text-[0.625rem] leading-none text-text-tertiary"
        >
          <span>
            {min}
            {suffix}
          </span>
          <span>
            {max}
            {suffix}
          </span>
        </div>
      </div>
      <div className="relative w-[4.5rem] shrink-0">
        <Input
          type="number"
          aria-label={label}
          value={text}
          min={min}
          max={max}
          step={effectiveStep}
          disabled={disabled}
          placeholder={isMixed ? 'Mixed' : undefined}
          data-testid={testId ? `${testId}-input` : undefined}
          onChange={(e: ChangeEvent<HTMLInputElement>) =>
            setText(e.target.value)
          }
          onBlur={(e) => commitNumber(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              (e.currentTarget as HTMLInputElement).blur();
            }
          }}
          className={cn('h-8 text-sm', suffix && 'pr-6')}
        />
        {suffix && (
          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-text-tertiary">
            {suffix}
          </span>
        )}
      </div>
    </div>
  );
}
