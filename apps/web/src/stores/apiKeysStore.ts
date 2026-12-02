'use client';

import { create } from 'zustand';
import type { ApiKey } from '@vewport/shared-types';

interface ApiKeysState {
  apiKeysById: Record<string, ApiKey>;
  loading: boolean;
  error: string | null;
  setKeys: (keys: ApiKey[]) => void;
  upsertKey: (key: ApiKey) => void;
  removeKey: (id: string) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  reset: () => void;
}

const INITIAL_STATE: Pick<ApiKeysState, 'apiKeysById' | 'loading' | 'error'> = {
  apiKeysById: {},
  loading: false,
  error: null,
};

export const useApiKeysStore = create<ApiKeysState>()((set) => ({
  ...INITIAL_STATE,
  setKeys: (keys) => {
    const next: Record<string, ApiKey> = {};
    for (const k of keys) {
      next[k.id] = k;
    }
    set({ apiKeysById: next });
  },
  upsertKey: (key) =>
    set((state) => ({
      apiKeysById: { ...state.apiKeysById, [key.id]: key },
    })),
  removeKey: (id) =>
    set((state) => {
      const next = { ...state.apiKeysById };
      delete next[id];
      return { apiKeysById: next };
    }),
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),
  reset: () => set({ ...INITIAL_STATE }),
}));

export function selectApiKeysSorted(state: ApiKeysState): ApiKey[] {
  return Object.values(state.apiKeysById).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}
