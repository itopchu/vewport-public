import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { KioskCatalog } from '@vewport/shared-types';
import {
  cloneKioskCatalog,
  createKioskCatalog,
  deleteKioskCatalog,
  listKioskCatalogs,
  updateKioskCatalog,
  type CreateCatalogPayload,
  type UpdateCatalogPayload,
} from '@/lib/kiosk-api';
import { useAuthStore } from '@/stores/authStore';

// Internal query-key factory — used only within this module's own hooks;
// not exported (mirrors teamKeys' documented rationale in useTeam.ts).
const kioskCatalogsKeys = {
  all: (orgId: string | null, siteId: string | null) =>
    ['kiosk-catalogs', orgId, siteId] as const,
  list: (orgId: string | null, siteId: string | null) =>
    [...kioskCatalogsKeys.all(orgId, siteId), 'list'] as const,
};

/** List the org's kiosk catalogs (menus). */
export function useKioskCatalogsQuery(): UseQueryResult<KioskCatalog[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  return useQuery({
    queryKey: kioskCatalogsKeys.list(orgId, siteId),
    queryFn: listKioskCatalogs,
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

export function useCreateKioskCatalog() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (dto: CreateCatalogPayload) => createKioskCatalog(dto),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: kioskCatalogsKeys.all(orgId, siteId) }),
  });
}

export function useUpdateKioskCatalog() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateCatalogPayload }) =>
      updateKioskCatalog(id, patch),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: kioskCatalogsKeys.all(orgId, siteId) }),
  });
}

export function useDeleteKioskCatalog() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteKioskCatalog(id),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: kioskCatalogsKeys.all(orgId, siteId) }),
  });
}

/**
 * Clone a kiosk catalog (menu) from the active site into another site.
 * Invalidates the catalogs lists (across sites) so the target site's list shows
 * the copy once the operator switches to it.
 */
export function useCloneKioskCatalog() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, targetSiteId }: { id: string; targetSiteId: string }) =>
      cloneKioskCatalog(id, targetSiteId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: kioskCatalogsKeys.all(orgId, siteId) });
      qc.invalidateQueries({ queryKey: ['kiosk-catalogs'] });
    },
  });
}
