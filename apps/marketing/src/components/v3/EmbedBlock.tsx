import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { WindowChrome } from '@/components/v3/WindowChrome';

/**
 * A terminal/embed panel — the dev-grade signal the signage field lacks. A
 * tabbed `bg-inset` block with a mono body the caller fills (use `text-accent-fg`
 * for highlights, `text-ink-3` for comments). Static; the only motion is an
 * optional copy affordance the caller may add. Used for the 6-char pairing beat
 * and the embed/API story.
 */
export function EmbedBlock({
  title = 'screen.vewport',
  children,
  className,
}: {
  title?: string;
  children: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div className={cn('overflow-hidden rounded-md border border-line bg-bg-inset', className)}>
      <WindowChrome dots="sm">
        <span className="t-label text-ink-3">{title}</span>
      </WindowChrome>
      <div className="overflow-x-auto p-4 font-mono text-sm leading-relaxed text-ink-2">
        {children}
      </div>
    </div>
  );
}
