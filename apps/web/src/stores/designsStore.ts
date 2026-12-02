'use client';

import { useMemo } from 'react';
import { create } from 'zustand';
import type { Design } from '@vewport/shared-types';

interface DesignsState {
  designsById: Record<string, Design>;
  cursor: string | null;
  hasMore: boolean;
  setDesigns: (designs: Design[], cursor: string | null) => void;
  appendDesigns: (designs: Design[], cursor: string | null) => void;
  upsertDesign: (design: Design) => void;
  removeDesign: (id: string) => void;
  reset: () => void;
}

const INITIAL_STATE: Pick<DesignsState, 'designsById' | 'cursor' | 'hasMore'> = {
  designsById: {},
  cursor: null,
  hasMore: false,
};

export const useDesignsStore = create<DesignsState>()((set) => ({
  ...INITIAL_STATE,
  setDesigns: (designs, cursor) => {
    const next: Record<string, Design> = {};
    for (const d of designs) next[d.id] = d;
    set({ designsById: next, cursor, hasMore: cursor !== null });
  },
  appendDesigns: (designs, cursor) =>
    set((state) => {
      const next = { ...state.designsById };
      for (const d of designs) next[d.id] = d;
      return { designsById: next, cursor, hasMore: cursor !== null };
    }),
  upsertDesign: (design) =>
    set((state) => ({
      designsById: { ...state.designsById, [design.id]: design },
    })),
  removeDesign: (id) =>
    set((state) => {
      if (!(id in state.designsById)) return state;
      const { [id]: _removed, ...rest } = state.designsById;
      return { designsById: rest };
    }),
  reset: () => set({ ...INITIAL_STATE }),
}));

function sortByUpdatedDesc(items: Design[]): Design[] {
  return [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function useDesignsList(): Design[] {
  const map = useDesignsStore((state) => state.designsById);
  return useMemo(() => sortByUpdatedDesc(Object.values(map)), [map]);
}

export function useDesign(id: string | undefined): Design | undefined {
  return useDesignsStore((state) => (id ? state.designsById[id] : undefined));
}

export function useDesignsCursor(): { cursor: string | null; hasMore: boolean } {
  const cursor = useDesignsStore((state) => state.cursor);
  const hasMore = useDesignsStore((state) => state.hasMore);
  return { cursor, hasMore };
}
