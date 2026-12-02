'use client';

import { useEffect, useState, type ChangeEvent } from 'react';
import { Input } from '@/components/shared/input';

interface NumberInputProps {
  value: number;
  onCommit: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
  disabled?: boolean;
  /**
   * Session 6.7 Track A — when `true` the input renders empty and shows
   * `placeholder` instead of `value`. Used by the batch keyframe editor
   * to indicate "(mixed)" across N>1 selected keyframes whose values
   * disagree. A user-typed commit still flows through `onCommit`.
   */
  isMixed?: boolean;
  placeholder?: string;
  'data-testid'?: string;
}

export function NumberInput({
  value,
  onCommit,
  step = 1,
  min,
  max,
  suffix,
  disabled,
  isMixed = false,
  placeholder,
  'data-testid': testId,
}: NumberInputProps): JSX.Element {
  const [text, setText] = useState(() => (isMixed ? '' : String(value)));

  useEffect(() => {
    setText(isMixed ? '' : String(value));
  }, [value, isMixed]);

  const commit = (raw: string): void => {
    if (raw === '') {
      // Empty commit while mixed leaves the indeterminate state in
      // place — operator typed nothing, so nothing fans out.
      if (isMixed) return;
      setText(String(value));
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setText(isMixed ? '' : String(value));
      return;
    }
    let next = parsed;
    if (typeof min === 'number' && next < min) next = min;
    if (typeof max === 'number' && next > max) next = max;
    setText(String(next));
    if (isMixed || next !== value) onCommit(next);
  };

  return (
    <div className="relative">
      <Input
        type="number"
        value={text}
        step={step}
        min={min}
        max={max}
        disabled={disabled}
        placeholder={placeholder}
        data-testid={testId}
        onChange={(e: ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
        className="h-8 pr-8 text-sm"
      />
      {suffix && (
        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-text-tertiary">
          {suffix}
        </span>
      )}
    </div>
  );
}
