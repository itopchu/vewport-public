'use client';

/**
 * P1 #1 — TanStack Query hooks for the `/templates` cluster.
 *
 * Replaces the page-local `useEffect` + Zustand-store fetch loop that
 * previously drove `templates/page.tsx`. The query key always includes
 * the active organization id so that switching orgs invalidates the
 * cache automatically — this complements the `queryClient.clear()` the
 * dashboard shell already runs on org switch (belt and braces; either
 * alone is sufficient).
 *
 * The template list is meta-paginated server-side, but the page requests
 * a single large page (pageSize 100) and never advances `page`, so there
 * is no cursor / infinite-scroll concern here — one `useQuery` per
 * (org, filters) tuple is the right shape. `TemplateCard` /
 * `UseTemplateDialog` / `CreateTemplateDialog` still read the Zustand
 * `templatesStore` for their own concerns, so the store is intentionally
 * left in place; only the page's data fetch moves to React Query.
 */

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import type {
  Design,
  DesignTemplate,
  DesignTemplatesListPage,
  TemplateCategory,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import {
  createDesignFromTemplate,
  createTemplate,
  deleteTemplate,
  getTemplate,
  listTemplates,
  updateTemplate,
  type CreateTemplatePayload,
  type ListTemplatesParams,
  type UpdateTemplatePayload,
} from '@/lib/templates-api';

/**
 * Normalized filter tuple used in the list query key. Keeping the shape
 * stable (and free of `undefined`) means two filter states that differ
 * only by an absent-vs-empty field still share a cache entry.
 */
export interface TemplatesListFilters {
  category: TemplateCategory | null;
  q: string;
}

/**
 * Query-key factory. Every key is rooted at `['templates', orgId]` so a
 * single `invalidateQueries({ queryKey: templatesKeys.all(orgId) })`
 * (or an org switch) drops every list/detail entry for that org.
 */
export const templatesKeys = {
  all: (orgId: string | null) => ['templates', orgId] as const,
  list: (orgId: string | null, filters: TemplatesListFilters) =>
    [...templatesKeys.all(orgId), 'list', filters] as const,
  detail: (orgId: string | null, id: string) =>
    [...templatesKeys.all(orgId), 'detail', id] as const,
};

/** Page size the templates gallery requests in a single shot. */
export const TEMPLATES_PAGE_SIZE = 100;

/**
 * List hook for the template gallery. Fetches one large page for the
 * active org, scoped by category + search. Disabled until an org is
 * active so we never fire an org-less request during hydration.
 */
export function useTemplatesList(
  filters: TemplatesListFilters,
): UseQueryResult<DesignTemplatesListPage, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);

  return useQuery({
    queryKey: templatesKeys.list(orgId, filters),
    queryFn: (): Promise<DesignTemplatesListPage> => {
      const params: ListTemplatesParams = {
        page: 1,
        pageSize: TEMPLATES_PAGE_SIZE,
        category: filters.category ?? undefined,
        q: filters.q.length > 0 ? filters.q : undefined,
      };
      return listTemplates(params);
    },
    enabled: !!orgId,
    staleTime: 30_000,
    // Keep the previous category/search result on screen while the new
    // filter's request is in flight — mirrors the original page's SWR
    // behavior (cached rows render instantly; refetch silently) instead
    // of flashing the skeleton on every keystroke or category change.
    placeholderData: keepPreviousData,
  });
}

/**
 * Detail hook — fetches a single template by id for the active org.
 * Enabled only when a non-empty id is supplied.
 */
export function useTemplate(
  id: string | null,
): UseQueryResult<DesignTemplate, Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);

  return useQuery({
    queryKey: templatesKeys.detail(orgId, id ?? ''),
    queryFn: (): Promise<DesignTemplate> => {
      if (!id) {
        // `enabled` guards against this, but keep the queryFn total so the
        // return type stays a non-optional Promise<DesignTemplate>.
        throw new Error('Template id is required');
      }
      return getTemplate(id);
    },
    enabled: !!orgId && !!id,
    staleTime: 30_000,
  });
}

/**
 * Create a user-level template from an existing Design. Invalidates the
 * whole cluster on success so the gallery refetches with the new row.
 */
export function useCreateTemplate(): UseMutationResult<
  DesignTemplate,
  Error,
  CreateTemplatePayload
> {
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);

  return useMutation({
    mutationFn: (payload: CreateTemplatePayload): Promise<DesignTemplate> =>
      createTemplate(payload),
    onSuccess: (): void => {
      void queryClient.invalidateQueries({
        queryKey: templatesKeys.all(orgId),
      });
    },
  });
}

/** Arguments for {@link useUpdateTemplate}. */
export interface UpdateTemplateArgs {
  id: string;
  payload: UpdateTemplatePayload;
}

/**
 * Patch metadata on a user-owned template. Invalidates the cluster so the
 * gallery and any open detail view pick up the new fields.
 */
export function useUpdateTemplate(): UseMutationResult<
  DesignTemplate,
  Error,
  UpdateTemplateArgs
> {
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);

  return useMutation({
    mutationFn: ({ id, payload }: UpdateTemplateArgs): Promise<DesignTemplate> =>
      updateTemplate(id, payload),
    onSuccess: (): void => {
      void queryClient.invalidateQueries({
        queryKey: templatesKeys.all(orgId),
      });
    },
  });
}

/**
 * Delete a user-owned template. Invalidates the cluster on success so the
 * deleted row disappears from the gallery.
 */
export function useDeleteTemplate(): UseMutationResult<void, Error, string> {
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);

  return useMutation({
    mutationFn: (id: string): Promise<void> => deleteTemplate(id),
    onSuccess: (): void => {
      void queryClient.invalidateQueries({
        queryKey: templatesKeys.all(orgId),
      });
    },
  });
}

/** Arguments for {@link useCreateDesignFromTemplate}. */
export interface CreateDesignFromTemplateArgs {
  templateId: string;
  name: string;
}

/**
 * Instantiate a new Design from a template. This creates a row in the
 * Designs cluster (a different cache root), so there is nothing to
 * invalidate within the templates cluster; the caller navigates to the
 * new design on success.
 */
export function useCreateDesignFromTemplate(): UseMutationResult<
  Design,
  Error,
  CreateDesignFromTemplateArgs
> {
  return useMutation({
    mutationFn: ({ templateId, name }: CreateDesignFromTemplateArgs): Promise<Design> =>
      createDesignFromTemplate(templateId, { name }),
  });
}
