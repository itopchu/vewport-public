'use client';

import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export type CheckboxProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>;

/**
 * The canonical checkbox input.
 *
 * Extracted 2026-07-31: this exact class string was copy-pasted across six
 * form call sites (webhooks, SAML, API keys, alert rules, alert composer),
 * a REUSABILITY Rule 14 violation — and the reason checkboxes had no single
 * place to receive a touch floor.
 *
 * ⚠ The 44px target is NOT on this element. An `<input>` is a replaced
 * element, so it renders no `::before` to expand its hit area (the trick
 * `Switch` uses), and growing the box itself would produce a comically large
 * checkbox. Instead the WRAPPING `<label>` carries `max-lg:min-h-11`, which
 * makes the whole row the target — clicking a label toggles its control, so
 * that is a genuine 44px target and it tiles cleanly in a list instead of
 * overlapping its neighbours (MOBILE.md §3). Callers must keep that class on
 * the label; `CheckboxField` does it for you.
 */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      type="checkbox"
      className={cn(
        'h-4 w-4 shrink-0 rounded border-border bg-bg-tertiary',
        'accent-[color:var(--accent)]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
        'disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  ),
);
Checkbox.displayName = 'Checkbox';

interface CheckboxFieldProps extends CheckboxProps {
  /** Row content beside the box. */
  children: React.ReactNode;
  /** `start` when the content wraps to multiple lines. */
  align?: 'center' | 'start';
  /** Extra classes for the wrapping label. */
  labelClassName?: string;
}

/**
 * A checkbox plus its clickable row. Prefer this over hand-rolling the
 * `<label><Checkbox/>…</label>` pair — it carries the §3 touch floor.
 */
export function CheckboxField({
  children,
  align = 'center',
  labelClassName,
  ...props
}: CheckboxFieldProps): JSX.Element {
  return (
    <label
      className={cn(
        'flex cursor-pointer gap-2.5',
        align === 'start' ? 'items-start' : 'items-center',
        // Touch floor (MOBILE.md §3) — the row is the target, not the 16px box.
        'max-lg:min-h-11',
        labelClassName,
      )}
    >
      <Checkbox className={align === 'start' ? 'mt-0.5' : undefined} {...props} />
      {children}
    </label>
  );
}
