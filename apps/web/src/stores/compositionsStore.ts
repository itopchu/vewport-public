'use client';

import { useMemo } from 'react';
import { create } from 'zustand';
import type { Composition } from '@vewport/shared-types';

/**
 * List-page cache for compositions, mirroring `designsStore`: a flat
 * normalized map keyed by id so the list paints instantly on back
 * navigation while a background refetch reconciles it.
 */
interface CompositionsState {
  compositionsById: Record<string, Composition>;
  cursor: string | null;
  hasMore: boolean;
  setCompositions: (items: Composition[], cursor: string | null) => void;
  appendCompositions: (items: Composition[], cursor: string | null) => void;
  upsertComposition: (item: Composition) => void;
  removeComposition: (id: string) => void;
  reset: () => void;
}

const INITIAL_STATE: Pick<
  CompositionsState,
  'compositionsById' | 'cursor' | 'hasMore'
> = {
  compositionsById: {},
  cursor: null,
  hasMore: false,
};

export const useCompositionsStore = create<CompositionsState>()((set) => ({
  ...INITIAL_STATE,
  setCompositions: (items, cursor) => {
    const next: Record<string, Composition> = {};
    for (const c of items) next[c.id] = c;
    set({ compositionsById: next, cursor, hasMore: cursor !== null });
  },
  appendCompositions: (items, cursor) =>
    set((state) => {
      const next = { ...state.compositionsById };
      for (const c of items) next[c.id] = c;
      return { compositionsById: next, cursor, hasMore: cursor !== null };
    }),
  upsertComposition: (item) =>
    set((state) => ({
      compositionsById: { ...state.compositionsById, [item.id]: item },
    })),
  removeComposition: (id) =>
    set((state) => {
      if (!(id in state.compositionsById)) return state;
      const { [id]: _removed, ...rest } = state.compositionsById;
      return { compositionsById: rest };
    }),
  reset: () => set({ ...INITIAL_STATE }),
}));

function sortByUpdatedDesc(items: Composition[]): Composition[] {
  return [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function useCompositionsList(): Composition[] {
  const map = useCompositionsStore((state) => state.compositionsById);
  return useMemo(() => sortByUpdatedDesc(Object.values(map)), [map]);
}

export function useComposition(id: string | undefined): Composition | undefined {
  return useCompositionsStore((state) =>
    id ? state.compositionsById[id] : undefined,
  );
}

export function useCompositionsCursor(): {
  cursor: string | null;
  hasMore: boolean;
} {
  const cursor = useCompositionsStore((state) => state.cursor);
  const hasMore = useCompositionsStore((state) => state.hasMore);
  return { cursor, hasMore };
}
