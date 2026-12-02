import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { KioskApp } from '@vewport/shared-types';
import {
  cloneKioskApp,
  createKioskApp,
  deleteKioskApp,
  listKioskApps,
  updateKioskApp,
  type CreateKioskAppPayload,
  type UpdateKioskAppPayload,
} from '@/lib/kiosk-api';
import { useAuthStore } from '@/stores/authStore';

// Internal query-key factory — used only within this module's own hooks;
// not exported (mirrors teamKeys' documented rationale in useTeam.ts).
const kioskAppsKeys = {
  all: (orgId: string | null, siteId: string | null) =>
    ['kiosk-apps', orgId, siteId] as const,
  list: (orgId: string | null, siteId: string | null) =>
    [...kioskAppsKeys.all(orgId, siteId), 'list'] as const,
};

/**
 * List a site's Kiosk Apps. Defaults to the active site; pass an explicit
 * `siteIdOverride` to read a SPECIFIC site's apps regardless of the active site
 * — e.g. the screen-settings picker showing apps for the screen's own site.
 */
export function useKioskAppsQuery(
  siteIdOverride?: string | null,
): UseQueryResult<KioskApp[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const activeSiteId = useAuthStore((s) => s.activeSiteId);
  const siteId = siteIdOverride ?? activeSiteId;
  return useQuery({
    queryKey: kioskAppsKeys.list(orgId, siteId),
    queryFn: () => listKioskApps(siteId ?? undefined),
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/** Create a Kiosk App; invalidates the list on success. */
export function useCreateKioskApp() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (dto: CreateKioskAppPayload) => createKioskApp(dto),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: kioskAppsKeys.all(orgId, siteId) }),
  });
}

/** Update a Kiosk App; invalidates the list on success. */
export function useUpdateKioskApp() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateKioskAppPayload }) =>
      updateKioskApp(id, patch),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: kioskAppsKeys.all(orgId, siteId) }),
  });
}

/** Delete a Kiosk App; invalidates the list on success. */
export function useDeleteKioskApp() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteKioskApp(id),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: kioskAppsKeys.all(orgId, siteId) }),
  });
}

/**
 * Clone a Kiosk App (and its menu) from the active site into another site.
 * Invalidates BOTH the apps and catalogs lists on success — cloning an app with
 * a menu also creates a catalog in the target site. (Lists are per-site, so the
 * target site's lists refresh when the operator switches to it.)
 */
export function useCloneKioskApp() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, targetSiteId }: { id: string; targetSiteId: string }) =>
      cloneKioskApp(id, targetSiteId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: kioskAppsKeys.all(orgId, siteId) });
      qc.invalidateQueries({ queryKey: ['kiosk-apps'] });
      qc.invalidateQueries({ queryKey: ['kiosk-catalogs'] });
    },
  });
}
