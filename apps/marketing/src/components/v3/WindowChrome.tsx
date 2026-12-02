import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface WindowChromeProps {
  /** Dot size: 'sm' (0.5rem) for compact terminal/preview bars, 'md' (0.625rem) for the product window. */
  dots?: 'sm' | 'md';
  /** Bar content after the dots (a centered caption pill, a left title, etc.). */
  children?: ReactNode;
  className?: string;
}

/**
 * The window/terminal "traffic-light" header bar — three dots + a hairline
 * bottom border. Extracted so the dot triplet lives in exactly one place
 * (previously hand-written in ProductFrame, EmbedBlock and DesignerPreview).
 * Callers supply whatever sits after the dots (a centered caption, a mono
 * title…) as children and tune padding via className.
 */
export function WindowChrome({ dots = 'md', children, className }: WindowChromeProps): JSX.Element {
  const dot = dots === 'sm' ? 'h-2 w-2' : 'h-2.5 w-2.5';
  return (
    <div className={cn('flex items-center gap-2 border-b border-line px-4 py-2.5', className)}>
      <span className="flex gap-1.5" aria-hidden>
        <span className={cn('rounded-full bg-line-strong', dot)} />
        <span className={cn('rounded-full bg-line-strong', dot)} />
        <span className={cn('rounded-full bg-line-strong', dot)} />
      </span>
      {children}
    </div>
  );
}
