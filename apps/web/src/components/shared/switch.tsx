'use client';

import { forwardRef, type KeyboardEvent } from 'react';
import { cn } from '@/lib/utils';

export interface SwitchProps {
  /** Controlled on/off state. */
  checked: boolean;
  /** Fired with the next checked value when the user toggles. */
  onCheckedChange: (checked: boolean) => void;
  /** Accessible name. Use this OR associate via `id` + an external <label>. */
  label?: string;
  /** Element id so an external <label htmlFor> can drive focus + activation. */
  id?: string;
  disabled?: boolean;
  className?: string;
  /** Forwarded to the underlying control for tests. */
  'data-testid'?: string;
}

/**
 * Accessible toggle switch — no external dependency. Renders a real focusable
 * `role="switch"` button with `aria-checked`, Space/Enter activation, a visible
 * focus ring, and a sliding thumb. Rem-based, dark-theme tokens. Controlled
 * only: pass `checked` + `onCheckedChange`.
 */
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(
  (
    { checked, onCheckedChange, label, id, disabled = false, className, ...rest },
    ref,
  ) => {
    const toggle = (): void => {
      if (disabled) return;
      onCheckedChange(!checked);
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
      if (disabled) return;
      // Space and Enter both flip a switch (Enter mirrors native checkbox
      // affordance some operators expect). Prevent Space from scrolling.
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        onCheckedChange(!checked);
      }
    };

    return (
      <button
        ref={ref}
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={toggle}
        onKeyDown={handleKeyDown}
        data-testid={rest['data-testid']}
        className={cn(
          'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full',
          // Touch floor (MOBILE.md §3). The 20×36px track is the intended
          // visual — growing it would resize every settings row — so the hit
          // area is expanded with a centred pseudo-element instead. A ::before
          // is painted by its host button and receives the same pointer events,
          // so this is a real 44×44 target, not decorative padding.
          "max-lg:before:absolute max-lg:before:left-1/2 max-lg:before:top-1/2 max-lg:before:content-['']",
          'max-lg:before:h-11 max-lg:before:w-11',
          'max-lg:before:-translate-x-1/2 max-lg:before:-translate-y-1/2',
          'border border-transparent transition-colors outline-none',
          'focus-visible:ring-2 focus-visible:ring-offset-2',
          'focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)]',
          'focus-visible:ring-offset-[color:var(--surface-base)]',
          'disabled:cursor-not-allowed disabled:opacity-50',
          checked
            ? 'bg-[color:var(--accent)]'
            : 'bg-[color:var(--surface-3)]',
          className,
        )}
      >
        <span
          aria-hidden
          className={cn(
            'pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm',
            'transition-transform duration-150',
            checked ? 'translate-x-[1.125rem]' : 'translate-x-0.5',
          )}
        />
      </button>
    );
  },
);
Switch.displayName = 'Switch';
