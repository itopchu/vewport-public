import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface DotItemProps {
  children: ReactNode;
  className?: string;
}

/**
 * A bullet row marked by a small accent dot (not a check icon). The shared
 * marker for the feature-spec bullet lists and the pricing tier feature rows,
 * so the dot's colour and size live in one place.
 */
export function DotItem({ children, className }: DotItemProps): JSX.Element {
  return (
    <li className={cn('flex items-start gap-3', className)}>
      <span
        aria-hidden
        className="mt-[0.45rem] h-1.5 w-1.5 shrink-0 rounded-full bg-accent-fg"
      />
      <span className="min-w-0 flex-1">{children}</span>
    </li>
  );
}
