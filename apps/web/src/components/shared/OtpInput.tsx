'use client';

import { useRef, type ClipboardEvent, type KeyboardEvent } from 'react';
import { cn } from '@/lib/utils';

export interface OtpInputProps {
  /** Number of digit cells. Defaults to 6 (TOTP standard). */
  length?: number;
  /** Controlled digit-only value, left-aligned (e.g. `"123"` while typing). */
  value: string;
  onChange: (value: string) => void;
  /** Fired once, exactly when `value` reaches `length` digits. */
  onComplete?: (value: string) => void;
  autoFocus?: boolean;
  disabled?: boolean;
  hasError?: boolean;
  /** Accessible name for the whole group (`role="group"` `aria-label`). */
  groupLabel: string;
  /**
   * Per-cell `aria-label`, e.g. `(index, total) => \`Digit ${index} of ${total}\``.
   * Defaults to an English "Digit N of M" for callers that don't localize.
   */
  getDigitLabel?: (index: number, total: number) => string;
  name?: string;
  /** `data-testid` prefix; cells get `${testId}-${index}`. */
  testId?: string;
  className?: string;
}

const DEFAULT_LENGTH = 6;

function defaultDigitLabel(index: number, total: number): string {
  return `Digit ${index} of ${total}`;
}

function onlyDigits(raw: string): string {
  return raw.replace(/\D/g, '');
}

/**
 * A 6-digit (configurable) segmented numeric code input for TOTP entry.
 * Replaces the 5+ hand-rolled `<Input inputMode="numeric">` fields across
 * auth/settings/admin (UX_PROGRAM_2026-08 Phase 5, ADR 192).
 *
 * NUMERIC ONLY — this is for TOTP authenticator codes. Alphanumeric
 * recovery codes (`XXXX-XXXX`) must keep using a plain text `Input`; a
 * surface that accepts either needs an explicit mode toggle, not this
 * component forced into `inputMode="text"`.
 *
 * `value` is a plain digit string with no gap placeholders — typing or
 * pasting always fills left-to-right from the first empty cell, matching
 * how every OTP input in the wild behaves (clicking ahead to a cell past
 * the current fill point still appends at the fill point, not the click
 * target — a deliberate, documented simplification).
 */
export function OtpInput({
  length = DEFAULT_LENGTH,
  value,
  onChange,
  onComplete,
  autoFocus = false,
  disabled = false,
  hasError = false,
  groupLabel,
  getDigitLabel = defaultDigitLabel,
  name,
  testId,
  className,
}: OtpInputProps): JSX.Element {
  const cellRefs = useRef<Array<HTMLInputElement | null>>([]);

  function commit(newValue: string, focusIndex: number | null): void {
    const clipped = newValue.slice(0, length);
    onChange(clipped);
    if (focusIndex !== null) {
      const target = cellRefs.current[Math.min(focusIndex, length - 1)];
      // Autofill can land before the browser has finished laying out the
      // just-updated cell; deferring one frame keeps the focus move honest.
      requestAnimationFrame(() => target?.focus());
    }
    if (clipped.length === length) {
      onComplete?.(clipped);
    }
  }

  function handleChange(index: number, raw: string): void {
    const digits = onlyDigits(raw);
    if (digits.length === 0) {
      // Cleared via keyboard delete on some browsers' input event.
      commit(value.slice(0, index) + value.slice(index + 1), index);
      return;
    }
    if (digits.length > 1) {
      // Autofill (e.g. iOS SMS one-time-code) can drop the whole code into
      // whichever cell is focused, ignoring maxLength.
      commit(value.slice(0, index) + digits, index + digits.length);
      return;
    }
    const newValue = value.slice(0, index) + digits + value.slice(index + 1);
    commit(newValue, index + 1);
  }

  function handleKeyDown(index: number, e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Backspace') {
      const hasDigitHere = Boolean(value[index]);
      if (!hasDigitHere && index > 0) {
        e.preventDefault();
        commit(value.slice(0, index - 1) + value.slice(index), index - 1);
      }
      // else: let the native input event clear this cell (handleChange fires).
      return;
    }
    if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      cellRefs.current[index - 1]?.focus();
      return;
    }
    if (e.key === 'ArrowRight' && index < length - 1) {
      e.preventDefault();
      cellRefs.current[index + 1]?.focus();
    }
  }

  function handlePaste(index: number, e: ClipboardEvent<HTMLInputElement>): void {
    e.preventDefault();
    const digits = onlyDigits(e.clipboardData.getData('text'));
    if (!digits) return;
    commit(value.slice(0, index) + digits, index + digits.length);
  }

  const cells = Array.from({ length }, (_, i) => value[i] ?? '');

  return (
    <div
      role="group"
      aria-label={groupLabel}
      className={cn('flex gap-2', className)}
    >
      {cells.map((digit, index) => (
        <input
          key={index}
          ref={(el) => {
            cellRefs.current[index] = el;
          }}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete={index === 0 ? 'one-time-code' : 'off'}
          maxLength={length}
          value={digit}
          disabled={disabled}
          autoFocus={autoFocus && index === 0}
          aria-label={getDigitLabel(index + 1, length)}
          name={name ? `${name}-${index}` : undefined}
          data-testid={testId ? `${testId}-${index}` : undefined}
          onChange={(e) => handleChange(index, e.target.value)}
          onKeyDown={(e) => handleKeyDown(index, e)}
          onPaste={(e) => handlePaste(index, e)}
          onFocus={(e) => e.currentTarget.select()}
          className={cn(
            'h-11 w-9 rounded-md border border-border bg-bg-tertiary text-center text-lg font-medium text-text-primary',
            'transition-colors outline-none',
            'focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted',
            'disabled:cursor-not-allowed disabled:opacity-50',
            // Touch floor (MOBILE.md §3): 44px on touch, tighter on pointer.
            'max-lg:h-11 max-lg:w-11',
            hasError &&
              'border-status-error focus:border-status-error focus:ring-[color:color-mix(in_oklch,var(--danger)_30%,transparent)]',
          )}
        />
      ))}
    </div>
  );
}
