'use client';

import { useMemo } from 'react';
import type { RenderOptions } from '@vewport/renderer';
import { useActiveWidgetPlugins } from './useWidgetPlugins';
import { useAuthStore } from '@/stores/authStore';
import { env } from '@/lib/env';

/** Explicit per-workspace preview catalogue; never mutates the player's process registry. */
export function usePreviewWidgetOptions(): RenderOptions {
  const orgId = useAuthStore((state) => state.activeOrgId);
  const { data: plugins } = useActiveWidgetPlugins();
  return useMemo(() => ({
    widgetsApiBaseUrl: env.apiBaseUrl,
    orgWidgetPlugins: (plugins ?? []).filter((plugin) => plugin.organizationId === orgId && plugin.status === 'active').map((plugin) => ({
      id: plugin.id, slug: plugin.slug, version: plugin.version, entryUrl: plugin.bundleUrl,
      mode: plugin.mode, size: plugin.size, dataNeeds: plugin.dataNeeds,
      deliveryProfile: plugin.deliveryProfile,
    })),
    getAuthHeaders: (): Record<string, string> => {
      const current = useAuthStore.getState();
      // An old preview cannot attach a new workspace's authority before React disposes it.
      if (!orgId || current.activeOrgId !== orgId || !current.accessToken) return {};
      return { Authorization: 'Bearer ' + current.accessToken, 'X-Org-Id': orgId };
    },
  }), [plugins, orgId]);
}
