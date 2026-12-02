'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useWindowVirtualizer } from '@tanstack/react-virtual';

interface WindowVirtualListProps<T> {
  /** The full set of rows to virtualize. Only the visible window is mounted. */
  items: T[];
  /** Stable key per row (id) so React reconciliation + measurement stay correct. */
  getKey: (item: T, index: number) => string;
  /** Render one row. Bake any inter-row spacing INTO the row (e.g. a `pb-3`
   *  wrapper) and leave {@link gap} at 0 — the virtualizer measures real row
   *  height, so rem-based spacing scales with zoom/font-size. */
  renderItem: (item: T, index: number) => ReactNode;
  /** Initial px estimate per row before real measurement kicks in (a perf hint,
   *  not authored layout — actual positions come from `measureElement`). */
  estimateSize?: number;
  /** Extra rows rendered above/below the viewport to smooth fast scrolling. */
  overscan?: number;
  /** Fixed px gap between rows. Prefer baking spacing into the row instead. */
  gap?: number;
  /** Invoked once when the user scrolls within {@link endReachedItems} rows of
   *  the end — drives infinite loading. Guard re-entrancy in the caller. */
  onEndReached?: () => void;
  /** How many rows from the end to trigger {@link onEndReached}. Default 8. */
  endReachedItems?: number;
  className?: string;
}

/**
 * Window-scroll virtualized vertical list. Mounts only the visible rows (plus
 * overscan) regardless of `items.length`, so a 1,000-row list costs the same
 * DOM as a 20-row one. Built on `@tanstack/react-virtual`'s window virtualizer,
 * so it preserves the page's normal "whole document scrolls" UX — no inner
 * scroll container, no fixed height.
 *
 * Heights are MEASURED (`measureElement`), so variable-height rows and rem-based
 * sizing both work; `estimateSize` is only the pre-measurement guess.
 */
export function WindowVirtualList<T>({
  items,
  getKey,
  renderItem,
  estimateSize = 72,
  overscan = 8,
  gap = 0,
  onEndReached,
  endReachedItems = 8,
  className,
}: WindowVirtualListProps<T>): JSX.Element {
  const parentRef = useRef<HTMLDivElement | null>(null);
  // The list starts partway down the document (header/toolbar above it). The
  // window virtualizer needs that offset as `scrollMargin` to map window scroll
  // onto row positions. Re-measured on layout + resize.
  const [scrollMargin, setScrollMargin] = useState(0);

  useLayoutEffect(() => {
    const measure = (): void => {
      const el = parentRef.current;
      if (!el) return;
      // offsetTop relative to the document (window scroller).
      const rectTop = el.getBoundingClientRect().top + window.scrollY;
      setScrollMargin(rectTop);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  const virtualizer = useWindowVirtualizer({
    count: items.length,
    estimateSize: () => estimateSize,
    overscan,
    gap,
    scrollMargin,
  });

  const virtualItems = virtualizer.getVirtualItems();

  // Infinite-load trigger: fire when the furthest rendered row is within
  // `endReachedItems` of the end. The caller is responsible for not re-fetching
  // a page already in flight (TanStack Query's `isFetchingNextPage`).
  const onEndReachedRef = useRef(onEndReached);
  onEndReachedRef.current = onEndReached;
  const lastIndex = virtualItems[virtualItems.length - 1]?.index ?? 0;
  useEffect(() => {
    if (!onEndReachedRef.current) return;
    if (items.length === 0) return;
    if (lastIndex >= items.length - 1 - endReachedItems) {
      onEndReachedRef.current();
    }
  }, [lastIndex, items.length, endReachedItems]);

  const measureRef = useCallback(
    (node: HTMLElement | null) => {
      if (node) virtualizer.measureElement(node);
    },
    [virtualizer],
  );

  return (
    <div ref={parentRef} className={className}>
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          position: 'relative',
          width: '100%',
        }}
      >
        {virtualItems.map((virtualRow) => {
          const item = items[virtualRow.index];
          if (item === undefined) return null;
          return (
            <div
              key={getKey(item, virtualRow.index)}
              data-index={virtualRow.index}
              ref={measureRef}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`,
              }}
            >
              {renderItem(item, virtualRow.index)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
