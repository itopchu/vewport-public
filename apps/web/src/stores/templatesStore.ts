'use client';

import { useMemo } from 'react';
import { create } from 'zustand';
import type { DesignTemplate, TemplateCategory } from '@vewport/shared-types';

/**
 * Non-persisted Zustand store for the template gallery. Filter state is
 * colocated here so the page can re-fetch in response to it without
 * re-rendering unrelated components.
 */
interface TemplatesState {
  byId: Record<string, DesignTemplate>;
  order: string[];
  total: number;
  page: number;
  pageSize: number;
  category: TemplateCategory | null;
  search: string;
  setPage: (templates: DesignTemplate[], total: number, page: number, pageSize: number) => void;
  upsertTemplate: (template: DesignTemplate) => void;
  setCategory: (category: TemplateCategory | null) => void;
  setSearch: (search: string) => void;
  reset: () => void;
}

const INITIAL: Pick<
  TemplatesState,
  'byId' | 'order' | 'total' | 'page' | 'pageSize' | 'category' | 'search'
> = {
  byId: {},
  order: [],
  total: 0,
  page: 1,
  pageSize: 50,
  category: null,
  search: '',
};

export const useTemplatesStore = create<TemplatesState>()((set) => ({
  ...INITIAL,
  setPage: (templates, total, page, pageSize) => {
    const byId: Record<string, DesignTemplate> = {};
    const order: string[] = [];
    for (const t of templates) {
      byId[t.id] = t;
      order.push(t.id);
    }
    set({ byId, order, total, page, pageSize });
  },
  upsertTemplate: (template) =>
    set((state) => {
      const byId = { ...state.byId, [template.id]: template };
      const order = state.order.includes(template.id)
        ? state.order
        : [...state.order, template.id];
      return { byId, order };
    }),
  setCategory: (category) => set({ category }),
  setSearch: (search) => set({ search }),
  reset: () => set(INITIAL),
}));

export function useTemplatesList(): DesignTemplate[] {
  const byId = useTemplatesStore((s) => s.byId);
  const order = useTemplatesStore((s) => s.order);
  return useMemo(() => {
    const out: DesignTemplate[] = [];
    for (const id of order) {
      const t = byId[id];
      if (t) out.push(t);
    }
    return out;
  }, [byId, order]);
}

export function useTemplate(id: string | null | undefined): DesignTemplate | null {
  return useTemplatesStore((s) => (id ? (s.byId[id] ?? null) : null));
}
