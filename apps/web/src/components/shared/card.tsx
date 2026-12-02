import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

/**
 * Phase A token migration:
 * - `bg` consumes `--surface-1` directly (was `--bg-secondary` alias).
 * - `border` consumes `--border-1` directly (was `--border` alias).
 * - Hover (border bump + accent-tinted lift) is now opt-in via `interactive`.
 *   Static cards have no hover, which keeps page-level info panels still
 *   instead of pulsing every time the cursor crosses them.
 */
export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /**
   * When true, the card reacts to hover with a border bump and a subtle
   * accent-tinted shadow lift. Use for clickable cards (links, list items,
   * dialog triggers). Default: false.
   */
  interactive?: boolean;
}

export const Card = forwardRef<HTMLDivElement, CardProps>(
  ({ className, interactive = false, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        'rounded-lg border p-6',
        'bg-[color:var(--surface-1)] border-[color:var(--border-1)]',
        interactive && [
          'transition-[border-color,box-shadow,transform] duration-200',
          'hover:border-[color:var(--border-2)]',
          'hover:shadow-[0_4px_12px_-4px_color-mix(in_oklch,var(--accent)_15%,transparent)]',
        ],
        className,
      )}
      {...props}
    />
  ),
);
Card.displayName = 'Card';

export const CardHeader = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn('mb-4 space-y-1', className)} {...props} />
  ),
);
CardHeader.displayName = 'CardHeader';

export interface CardTitleProps extends HTMLAttributes<HTMLHeadingElement> {
  /**
   * Heading level to render. Defaults to `h3` (the historical element).
   * Pass `h2` etc. where the surrounding page needs a sequentially-correct
   * heading order (a11y `heading-order`): e.g. a section card directly under
   * the page `h1` should be `h2`, not skip to `h3`.
   */
  as?: 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
}

export const CardTitle = forwardRef<HTMLHeadingElement, CardTitleProps>(
  ({ className, as: Tag = 'h3', ...props }, ref) => (
    <Tag
      ref={ref}
      className={cn('font-display text-lg font-semibold text-[color:var(--text-1)]', className)}
      {...props}
    />
  ),
);
CardTitle.displayName = 'CardTitle';

export const CardDescription = forwardRef<HTMLParagraphElement, HTMLAttributes<HTMLParagraphElement>>(
  ({ className, ...props }, ref) => (
    <p ref={ref} className={cn('text-sm text-[color:var(--text-2)]', className)} {...props} />
  ),
);
CardDescription.displayName = 'CardDescription';

export const CardContent = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn('space-y-4', className)} {...props} />
  ),
);
CardContent.displayName = 'CardContent';
