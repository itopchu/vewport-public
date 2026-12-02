'use client';

import { forwardRef, type TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export interface TextareaProps
  extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  error?: boolean;
}

/**
 * Shared multi-line text primitive. Same surface/border/focus treatment
 * as the `Input` primitive (no fixed height; `py-2`). Call sites that
 * need a monospace/size variant override via `className`.
 */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, error, ...props }, ref) => {
    return (
      <textarea
        ref={ref}
        className={cn(
          'flex w-full rounded-md bg-bg-tertiary px-3 py-2 text-sm text-text-primary',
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
Textarea.displayName = 'Textarea';
