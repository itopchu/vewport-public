'use client';

import { useMemo } from 'react';
import { create } from 'zustand';
import type { ScheduleRule } from '@vewport/shared-types';

interface SchedulesState {
  schedulesById: Record<string, ScheduleRule>;
  cursor: string | null;
  hasMore: boolean;
  setSchedules: (items: ScheduleRule[], cursor: string | null) => void;
  appendSchedules: (items: ScheduleRule[], cursor: string | null) => void;
  upsertSchedule: (item: ScheduleRule) => void;
  removeSchedule: (id: string) => void;
  reset: () => void;
}

const INITIAL: Pick<SchedulesState, 'schedulesById' | 'cursor' | 'hasMore'> = {
  schedulesById: {},
  cursor: null,
  hasMore: false,
};

export const useSchedulesStore = create<SchedulesState>()((set) => ({
  ...INITIAL,
  setSchedules: (items, cursor) => {
    const next: Record<string, ScheduleRule> = {};
    for (const s of items) next[s.id] = s;
    set({ schedulesById: next, cursor, hasMore: cursor !== null });
  },
  appendSchedules: (items, cursor) =>
    set((state) => {
      const next = { ...state.schedulesById };
      for (const s of items) next[s.id] = s;
      return { schedulesById: next, cursor, hasMore: cursor !== null };
    }),
  upsertSchedule: (item) =>
    set((state) => ({
      schedulesById: { ...state.schedulesById, [item.id]: item },
    })),
  removeSchedule: (id) =>
    set((state) => {
      const next = { ...state.schedulesById };
      delete next[id];
      return { schedulesById: next };
    }),
  reset: () => set(INITIAL),
}));

export function useSchedulesList(): ScheduleRule[] {
  const byId = useSchedulesStore((s) => s.schedulesById);
  return useMemo(
    () =>
      Object.values(byId).sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      ),
    [byId],
  );
}

export function useSchedule(id: string | null | undefined): ScheduleRule | null {
  return useSchedulesStore((s) => (id ? (s.schedulesById[id] ?? null) : null));
}
