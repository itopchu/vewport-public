import { useEffect, useMemo } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type {
  CreateSitePayload,
  Site,
  UpdateSitePayload,
} from '@vewport/shared-types';
import {
  createSite,
  deleteSite,
  listSites,
  makeDefaultSite,
  updateSite,
} from '@/lib/sites-api';
import { useAuthStore } from '@/stores/authStore';

// Internal query-key factory — used only within this module's own hooks;
// not exported (mirrors teamKeys' documented rationale in useTeam.ts).
const sitesKeys = {
  all: (orgId: string | null) => ['sites', orgId] as const,
};

/** List the active org's sites (default first). */
export function useSitesQuery(): UseQueryResult<Site[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: sitesKeys.all(orgId),
    queryFn: listSites,
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/** Create a site; invalidates the list on success. */
export function useCreateSite() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateSitePayload) => createSite(payload),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: sitesKeys.all(orgId) }),
  });
}

/** Update a site; invalidates the list on success. */
export function useUpdateSite() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateSitePayload }) =>
      updateSite(id, patch),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: sitesKeys.all(orgId) }),
  });
}

/** Make a site the org default; invalidates the list on success. */
export function useMakeDefaultSite() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => makeDefaultSite(id),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: sitesKeys.all(orgId) }),
  });
}

/** Delete a site; invalidates the list on success. */
export function useDeleteSite() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteSite(id),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: sitesKeys.all(orgId) }),
  });
}

export interface UseActiveSiteResult {
  sites: Site[];
  activeSite: Site | null;
  activeSiteId: string | null;
  setActiveSite: (siteId: string | null) => void;
}

/**
 * Resolves and BOOTSTRAPS the active site. When the org's sites have loaded
 * and `activeSiteId` is null or no longer points at a site in the list (e.g.
 * after login or an org switch reset it to null), it selects the org's default
 * site — the one flagged `isDefault`, else the first — so every site-scoped
 * request has a valid `X-Site-Id`. Mirrors how the active org is always
 * resolved to a member org.
 */
export function useActiveSite(): UseActiveSiteResult {
  const { data } = useSitesQuery();
  const activeSiteId = useAuthStore((s) => s.activeSiteId);
  const setActiveSite = useAuthStore((s) => s.setActiveSite);

  // Memoized on `data`: a bare `data ?? []` mints a fresh array every render,
  // and `sites` is a dependency of the effect below — so the default-site
  // reconciliation was re-running on EVERY render instead of when the site
  // list actually changed.
  const sites = useMemo(() => data ?? [], [data]);

  useEffect(() => {
    if (sites.length === 0) return;
    const valid =
      activeSiteId !== null && sites.some((site) => site.id === activeSiteId);
    if (valid) return;
    const defaultSite = sites.find((site) => site.isDefault) ?? sites[0];
    if (defaultSite) {
      setActiveSite(defaultSite.id);
    }
  }, [sites, activeSiteId, setActiveSite]);

  const activeSite =
    sites.find((site) => site.id === activeSiteId) ?? null;

  return { sites, activeSite, activeSiteId, setActiveSite };
}
