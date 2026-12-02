'use client';

/**
 * ADR 183 — third-party widget plugins data layer (SW3).
 *
 * A single TanStack Query feeds BOTH the settings "Widget plugins" management
 * card and the designer palette's "Org plugins" group, so an upload in settings
 * shows up in the palette (and status changes propagate) off one cache entry.
 * The manifest query backs the designer's host-rendered config form.
 *
 * Query keys embed the active org id (from `useAuthStore`) so an org switch
 * produces a fresh cache entry and never reads another tenant's plugins.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { WidgetPlugin, WidgetPluginManifest } from '@vewport/shared-types';
import {
  deleteWidgetPlugin,
  getWidgetPluginManifest,
  listWidgetPlugins,
  updateWidgetPlugin,
  uploadWidgetPlugin,
} from '@/lib/widget-plugins-api';
import { useAuthStore } from '@/stores/authStore';

// Internal query-key factory — used only within this module's own hooks;
// not exported (mirrors teamKeys' documented rationale in useTeam.ts).
const widgetPluginsKeys = {
  all: (orgId: string | null) => ['widget-plugins', orgId] as const,
  list: (orgId: string | null) =>
    [...widgetPluginsKeys.all(orgId), 'list'] as const,
  manifest: (orgId: string | null, id: string) =>
    [...widgetPluginsKeys.all(orgId), 'manifest', id] as const,
};

/** List the active org's installed widget plugins (all statuses). */
export function useWidgetPlugins(): UseQueryResult<WidgetPlugin[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: widgetPluginsKeys.list(orgId),
    queryFn: () => listWidgetPlugins(),
    enabled: !!orgId,
    staleTime: 60_000,
  });
}

/**
 * The org's ACTIVE plugins only — what the designer palette places. Derived
 * from the same cache entry as {@link useWidgetPlugins} so no extra request.
 */
export function useActiveWidgetPlugins(): UseQueryResult<WidgetPlugin[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: widgetPluginsKeys.list(orgId),
    queryFn: () => listWidgetPlugins(),
    enabled: !!orgId,
    staleTime: 60_000,
    select: (plugins) => plugins.filter((p) => p.status === 'active'),
  });
}

/**
 * Fetch a plugin's manifest for the designer config form. Enabled only when an
 * id is provided (a WIDGET_PLUGIN element is selected). Manifests are immutable
 * for a given plugin version, so cache them long.
 */
export function useWidgetPluginManifest(
  id: string | null,
): UseQueryResult<WidgetPluginManifest, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: widgetPluginsKeys.manifest(orgId, id ?? ''),
    queryFn: () => getWidgetPluginManifest(id as string),
    enabled: !!orgId && !!id,
    staleTime: Infinity,
  });
}

/** Upload a new plugin bundle, then refresh the list. */
export function useUploadWidgetPlugin(): UseMutationResult<
  WidgetPlugin,
  Error,
  File
> {
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (file: File) => uploadWidgetPlugin(file),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: widgetPluginsKeys.all(orgId),
      });
    },
  });
}

/** Enable/disable or rename a plugin, then refresh the list. */
export function useUpdateWidgetPlugin(): UseMutationResult<
  WidgetPlugin,
  Error,
  { id: string; name?: string; status?: 'active' | 'disabled' }
> {
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: ({ id, ...patch }) => updateWidgetPlugin(id, patch),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: widgetPluginsKeys.all(orgId),
      });
    },
  });
}

/** Delete a plugin, then refresh the list. */
export function useDeleteWidgetPlugin(): UseMutationResult<void, Error, string> {
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (id: string) => deleteWidgetPlugin(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: widgetPluginsKeys.all(orgId),
      });
    },
  });
}
