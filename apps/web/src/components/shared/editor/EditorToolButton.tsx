'use client';

import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * EditorToolButton — the one icon-button primitive for canvas-editor
 * toolbars (designer, composition composer, video-wall layout editor).
 * Unifies the three editors' previously divergent tool buttons: same
 * 2.25rem hit target, same hover/active treatment, same focus ring,
 * and a REQUIRED accessible name (`ariaLabel`) that doubles as the
 * hover `title` so icon-only buttons always describe themselves.
 *
 * `active` renders the pressed/toggled treatment AND sets
 * `aria-pressed`; leave it `undefined` for plain action buttons so
 * screen readers don't announce them as toggles.
 */
const editorToolButtonVariants = cva(
  [
    'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md',
    'transition-colors duration-150 outline-none',
    'focus-visible:ring-2',
    'focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)]',
    'disabled:pointer-events-none disabled:opacity-40',
  ].join(' '),
  {
    variants: {
      state: {
        default:
          'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary',
        active:
          'bg-bg-tertiary text-text-primary ring-1 ring-[color:var(--accent)]',
      },
    },
    defaultVariants: {
      state: 'default',
    },
  },
);

export interface EditorToolButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'title'>,
    Omit<VariantProps<typeof editorToolButtonVariants>, 'state'> {
  /**
   * Accessible name — required. Also used as the hover `title` unless a
   * separate `title` is given (e.g. a longer explanation of a disabled
   * state).
   */
  ariaLabel: string;
  /** Hover tooltip override; defaults to `ariaLabel`. */
  title?: string;
  /**
   * Toggle state. When provided (true/false) the button announces
   * itself as a toggle via `aria-pressed`; `true` also renders the
   * active visual treatment.
   */
  active?: boolean;
}

export const EditorToolButton = forwardRef<
  HTMLButtonElement,
  EditorToolButtonProps
>(({ ariaLabel, title, active, className, children, type, ...props }, ref) => {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-label={ariaLabel}
      title={title ?? ariaLabel}
      aria-pressed={active === undefined ? undefined : active}
      className={cn(
        editorToolButtonVariants({ state: active ? 'active' : 'default' }),
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
});
EditorToolButton.displayName = 'EditorToolButton';
