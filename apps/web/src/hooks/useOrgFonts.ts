'use client';

/**
 * ADR 179 — org brand fonts data layer.
 *
 * A single TanStack Query feeds BOTH the settings "Brand fonts" card and the
 * designer font picker's "Your fonts" group, so an upload in settings shows up
 * in the picker (and vice-versa) off one cache entry. `useRegisterOrgFonts`
 * additionally registers each fetched face with the browser (via the renderer's
 * `registerOrgFonts`) so the designer CANVAS renders text in the real face.
 *
 * Query keys embed the active org id (from `useAuthStore`) so an org switch
 * produces a fresh cache entry and never reads another tenant's fonts.
 */

import { useEffect } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { registerOrgFonts } from '@vewport/renderer';
import {
  addOrgFont,
  deleteOrgFont,
  listOrgFonts,
  type OrgFont,
} from '@/lib/fonts-api';
import { useAuthStore } from '@/stores/authStore';

// Internal query-key factory — used only within this module's own hooks;
// not exported (mirrors teamKeys' documented rationale in useTeam.ts).
const orgFontsKeys = {
  all: (orgId: string | null) => ['org-fonts', orgId] as const,
  list: (orgId: string | null) => [...orgFontsKeys.all(orgId), 'list'] as const,
};

/** List the active org's uploaded brand fonts. */
export function useOrgFonts(): UseQueryResult<OrgFont[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: orgFontsKeys.list(orgId),
    queryFn: () => listOrgFonts(),
    enabled: !!orgId,
    staleTime: 60_000,
  });
}

/**
 * Fetch the org fonts AND register each face with the browser so the designer
 * canvas (and any DOM preview) renders text in the real face rather than a
 * fallback. Mount high in the designer (see `DesignerShell`) so the faces are
 * registered before the first design paint. Returns the query for callers that
 * also want the list.
 */
export function useRegisterOrgFonts(): UseQueryResult<OrgFont[], Error> {
  const query = useOrgFonts();
  const fonts = query.data;
  useEffect(() => {
    if (!fonts || fonts.length === 0) return;
    void registerOrgFonts(
      fonts.map((f) => ({ family: f.family, url: f.url })),
    );
  }, [fonts]);
  return query;
}

/** Upload a new brand font, then refresh the list. */
export function useAddOrgFont(): UseMutationResult<
  OrgFont,
  Error,
  { file: File; family: string }
> {
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: ({ file, family }: { file: File; family: string }) =>
      addOrgFont(file, family),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: orgFontsKeys.all(orgId) });
    },
  });
}

/** Delete a brand font, then refresh the list. */
export function useDeleteOrgFont(): UseMutationResult<void, Error, string> {
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (id: string) => deleteOrgFont(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: orgFontsKeys.all(orgId) });
    },
  });
}
