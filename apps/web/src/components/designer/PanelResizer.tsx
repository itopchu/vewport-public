'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

interface PanelResizerProps {
  side: 'left' | 'right';
  width: number;
  minWidth: number;
  maxWidth: number;
  onWidth: (next: number) => void;
  ariaLabel: string;
}

export function PanelResizer({
  side,
  width,
  minWidth,
  maxWidth,
  onWidth,
  ariaLabel,
}: PanelResizerProps): JSX.Element {
  const [dragging, setDragging] = useState(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(0);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      startXRef.current = event.clientX;
      startWidthRef.current = width;
      setDragging(true);
    },
    [width],
  );

  useEffect(() => {
    if (!dragging) return;

    const handleMove = (event: PointerEvent): void => {
      const delta = event.clientX - startXRef.current;
      const next =
        side === 'left' ? startWidthRef.current + delta : startWidthRef.current - delta;
      onWidth(next);
    };
    const handleUp = (): void => setDragging(false);

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [dragging, onWidth, side]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 32 : 8;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onWidth(side === 'left' ? width - step : width + step);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onWidth(side === 'left' ? width + step : width - step);
    } else if (event.key === 'Home') {
      event.preventDefault();
      onWidth(minWidth);
    } else if (event.key === 'End') {
      event.preventDefault();
      onWidth(maxWidth);
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      tabIndex={0}
      data-testid={`panel-resizer-${side}`}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      className={cn(
        'group relative flex w-1 shrink-0 cursor-col-resize items-stretch bg-[color:var(--border-1)] transition-colors hover:bg-[color:var(--accent-soft)]',
        dragging && 'bg-[color:var(--accent)]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)]',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'absolute inset-y-0 left-1/2 w-3 -translate-x-1/2',
        )}
      />
    </div>
  );
}
