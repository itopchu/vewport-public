'use client';

import { useRef, type ElementType, type PointerEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface SpotlightCardProps {
  children: ReactNode;
  as?: ElementType;
  className?: string;
}

/**
 * An interactive hairline card — a Panel with a cursor-tracked accent spotlight
 * (`.ip-spotlight`, fed `--mx/--my` on pointer move) and a 1px hover lift. The
 * only motion is the hover spotlight; it self-disables under reduced motion.
 * No corner labels or icons.
 */
export function SpotlightCard({
  children,
  as: As = 'div',
  className,
}: SpotlightCardProps): JSX.Element {
  const ref = useRef<HTMLElement | null>(null);

  function handlePointerMove(event: PointerEvent<HTMLElement>): void {
    const node = ref.current;
    if (node === null) {
      return;
    }
    const rect = node.getBoundingClientRect();
    node.style.setProperty('--mx', `${event.clientX - rect.left}px`);
    node.style.setProperty('--my', `${event.clientY - rect.top}px`);
  }

  return (
    <As
      ref={ref}
      onPointerMove={handlePointerMove}
      className={cn('ip-panel ip-panel--interactive ip-spotlight p-5 sm:p-6', className)}
    >
      <div className="relative">{children}</div>
    </As>
  );
}
