'use client';

import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  error?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, error, type = 'text', ...props }, ref) => {
    return (
      <input
        ref={ref}
        type={type}
        className={cn(
          'flex h-10 w-full rounded-md bg-bg-tertiary px-3 text-sm text-text-primary',
          // Touch floor (MOBILE.md §3), same reasoning as `Select`: deliberately
          // `min-h` and not `h`, because dense call sites override the height
          // (`Slider`'s numeric field is `h-8`, `Combobox`'s search is `h-9`)
          // and tailwind-merge would let a bare `h-8` win over a `max-lg:h-11`.
          // A min-height survives those overrides, so every Input clears 44px
          // on touch without any call site opting in.
          'max-lg:min-h-11',
          'border border-border placeholder:text-text-tertiary',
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
Input.displayName = 'Input';
