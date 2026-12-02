import type { ElementType, ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface PanelProps {
  children: ReactNode;
  /** Emphasis variant — swaps the hairline for the gradient-hairline signature border. */
  emphasis?: boolean;
  /** Hover affordance (border lightens + 1px lift). Off for static data rows. */
  interactive?: boolean;
  as?: ElementType;
  className?: string;
}

/**
 * A clean hairline card — flat `bg-raised`, a 1px border, and an inset lit top
 * edge (not a frosted-glass blur box). The default content container. No corner
 * labels, codes, or crop-marks: the craft is in the surface and spacing, not in
 * decoration. `emphasis` draws the single gradient-hairline accent border.
 */
export function Panel({
  children,
  emphasis,
  interactive,
  as: As = 'div',
  className,
}: PanelProps): JSX.Element {
  return (
    <As
      className={cn(
        'ip-panel p-5 sm:p-6',
        emphasis && 'border-grad',
        interactive && 'ip-panel--interactive',
        className,
      )}
    >
      {children}
    </As>
  );
}
