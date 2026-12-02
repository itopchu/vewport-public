'use client';

import { create } from 'zustand';
import type { WebhookEndpoint } from '@vewport/shared-types';

/**
 * UI store for the Settings → Webhooks section.
 *
 * Holds the list of webhook endpoints keyed by id so the settings card,
 * the create/edit dialog, and per-row actions all read from one source.
 * No secret material is ever stored here — the full signing secret is
 * surfaced once, in-dialog, and never persisted to the store.
 */
interface WebhooksState {
  endpointsById: Record<string, WebhookEndpoint>;
  setEndpoints: (endpoints: WebhookEndpoint[]) => void;
  upsertEndpoint: (endpoint: WebhookEndpoint) => void;
  removeEndpoint: (id: string) => void;
  reset: () => void;
}

const INITIAL_STATE: Pick<WebhooksState, 'endpointsById'> = {
  endpointsById: {},
};

export const useWebhooksStore = create<WebhooksState>()((set) => ({
  ...INITIAL_STATE,
  setEndpoints: (endpoints) => {
    const next: Record<string, WebhookEndpoint> = {};
    for (const e of endpoints) {
      next[e.id] = e;
    }
    set({ endpointsById: next });
  },
  upsertEndpoint: (endpoint) =>
    set((state) => ({
      endpointsById: { ...state.endpointsById, [endpoint.id]: endpoint },
    })),
  removeEndpoint: (id) =>
    set((state) => {
      const next = { ...state.endpointsById };
      delete next[id];
      return { endpointsById: next };
    }),
  reset: () => set({ ...INITIAL_STATE }),
}));

/** Endpoints sorted newest-first. */
export function selectWebhookEndpointsSorted(
  state: WebhooksState,
): WebhookEndpoint[] {
  return Object.values(state.endpointsById).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}
