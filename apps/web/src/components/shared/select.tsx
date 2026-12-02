'use client';

import { forwardRef, type SelectHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  error?: boolean;
}

/**
 * Shared native-select primitive. Mirrors the `Input` primitive's
 * surface/border/focus treatment so selects stop diverging across the
 * app (timezone/language in Settings, group pickers in Screens, etc.).
 * Density-sensitive call sites can override size via `className` —
 * tailwind-merge resolves the conflict so the override wins while the
 * border + focus-ring + disabled treatment stay consistent.
 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, error, ...props }, ref) => {
    return (
      <select
        ref={ref}
        className={cn(
          'flex h-10 w-full rounded-md bg-bg-tertiary px-3 text-sm text-text-primary',
          // Touch floor (MOBILE.md §3). Deliberately `min-h` rather than `h`:
          // dense call sites override the height with `h-auto` + tight padding,
          // and tailwind-merge would let that win over a `max-lg:h-11`. A
          // min-height survives those overrides, so every Select clears 44px
          // on touch without any call site having to opt in.
          'max-lg:min-h-11',
          'border border-border',
          'transition-colors outline-none',
          'focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted',
          'disabled:cursor-not-allowed disabled:opacity-50',
          error &&
            'border-status-error focus:border-status-error focus:ring-[color:color-mix(in_oklch,var(--danger)_20%,transparent)]',
          className,
        )}
        {...props}
      />
    );
  },
);
Select.displayName = 'Select';
