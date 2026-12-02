'use client';

import { Slot } from '@radix-ui/react-slot';
import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * Phase A token migration:
 * - Variants now consume `--surface-*`, `--text-*`, `--border-*`, `--accent*`,
 *   `--error-500` directly instead of legacy aliases.
 * - Hover states are derived via `color-mix()` so they stay perceptually on
 *   the OKLCH curve no matter how the brand hue is retuned.
 * - `:focus-visible` ring uses `--accent` at 30% opacity for a calmer halo
 *   than the previous solid accent ring.
 */
const buttonVariants = cva(
  [
    'inline-flex items-center justify-center gap-2 font-medium rounded-md whitespace-nowrap',
    'transition-[background-color,border-color,box-shadow,color,transform] duration-150',
    'outline-none',
    'focus-visible:ring-2 focus-visible:ring-offset-2',
    'focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)]',
    'focus-visible:ring-offset-[color:var(--surface-base)]',
    'disabled:opacity-50 disabled:pointer-events-none',
    'active:scale-[0.98]',
  ].join(' '),
  {
    variants: {
      variant: {
        primary: [
          'bg-[color:var(--accent)] text-[color:var(--accent-on)]',
          'hover:bg-[color:var(--accent-strong)]',
          'active:bg-[color:color-mix(in_oklch,var(--accent-strong)_88%,black)]',
          'hover:shadow-[0_0_20px_color-mix(in_oklch,var(--accent)_30%,transparent)]',
        ].join(' '),
        secondary: [
          'bg-[color:var(--surface-2)] text-[color:var(--text-1)]',
          'border border-[color:var(--border-1)]',
          'hover:bg-[color:var(--surface-3)] hover:border-[color:var(--border-2)]',
          'active:bg-[color:color-mix(in_oklch,var(--surface-3)_88%,black)]',
        ].join(' '),
        ghost: [
          'bg-transparent text-[color:var(--text-2)]',
          'hover:bg-[color:var(--surface-2)] hover:text-[color:var(--text-1)]',
          'active:bg-[color:color-mix(in_oklch,var(--surface-2)_88%,black)]',
        ].join(' '),
        danger: [
          'bg-[color:var(--danger)] text-[color:var(--danger-on)]',
          'hover:bg-[color:color-mix(in_oklch,var(--danger)_90%,white)]',
          'active:bg-[color:color-mix(in_oklch,var(--danger)_88%,black)]',
          'hover:shadow-[0_0_20px_color-mix(in_oklch,var(--danger)_30%,transparent)]',
        ].join(' '),
        link: [
          'bg-transparent p-0 h-auto',
          // --accent is a fill that seats white text; as link text on a
          // surface it fails AA (esp. dark). Use the theme-aware brand
          // foreground; the underline carries the hover affordance.
          'text-[color:var(--tone-brand-fg)]',
          'underline-offset-4 hover:underline',
        ].join(' '),
      },
      // Touch floor (MOBILE.md §3): keep the dense desktop height, then raise
      // every size to the 44px `--touch-target-min` below `lg` so no button is
      // ever presented to a finger under the Apple-HIG floor. `lg` already
      // clears it. Pointer devices keep the tighter h-9/h-10.
      size: {
        sm: 'h-9 px-3 text-sm max-lg:h-11',
        md: 'h-10 px-4 text-sm max-lg:h-11',
        lg: 'h-11 px-6 text-base',
        icon: 'h-10 w-10 p-0 max-lg:h-11 max-lg:w-11',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
    },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /**
   * Explanatory hover/focus tooltip. Sets the native `title` (shown on
   * hover) and, when no `aria-label` is given, the accessible name too
   * — so icon-only buttons describe themselves to everyone.
   */
  tooltip?: string;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      type,
      tooltip,
      title,
      'aria-label': ariaLabel,
      ...props
    },
    ref,
  ) => {
    const Comp = asChild ? Slot : 'button';
    // Every button should describe itself on hover. Resolution order:
    // explicit tooltip → explicit title → fall back to the aria-label
    // (an icon button with an accessible name but no `title` leaves
    // sighted users with no hover hint — mirror it).
    const resolvedTitle = tooltip ?? title ?? ariaLabel ?? undefined;
    const resolvedAriaLabel = ariaLabel ?? tooltip ?? undefined;
    return (
      <Comp
        ref={ref}
        className={cn(buttonVariants({ variant, size }), className)}
        type={asChild ? undefined : (type ?? 'button')}
        title={resolvedTitle}
        aria-label={resolvedAriaLabel}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

export { buttonVariants };
