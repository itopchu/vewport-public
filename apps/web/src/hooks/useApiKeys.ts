'use client';

/**
 * P1 #1 — TanStack-Query data layer for the API-keys cluster.
 *
 * Replaces the legacy `useEffect` + `apiKeysStore.setKeys` fetch that
 * `ApiKeysSettingsCard` previously owned. The Zustand store
 * (`apiKeysStore`) is intentionally kept: `CreateApiKeyDialog` still
 * writes the freshly-minted key into it via `upsertKey`, and
 * `resetDomainStores` clears it on logout / org switch. Re-pointing the
 * dialog's optimistic write onto `queryClient.setQueryData` is a later
 * phase (see the cluster migration notes) — out of scope here.
 *
 * Query keys always embed the active org id (from `useAuthStore`) so an
 * org switch produces a fresh cache entry and the `queryClient.clear()`
 * wired into the dashboard shell is sufficient to drop stale data.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { ApiKey } from '@vewport/shared-types';
import { listApiKeys, revokeApiKey } from '@/lib/api-keys-api';
import { useAuthStore } from '@/stores/authStore';

/** Filters that affect which API keys the list query returns. */
export interface ApiKeysListFilters {
  includeRevoked: boolean;
}

/**
 * Query-key factory. `all` is the cluster root used for blanket
 * invalidation; `list` narrows by the filter set so toggling
 * "show revoked" produces a distinct cache entry. The active org id is
 * the first segment so org switches never read another tenant's cache.
 */
export const apiKeysKeys = {
  all: (orgId: string | null) => ['api-keys', orgId] as const,
  list: (orgId: string | null, filters: ApiKeysListFilters) =>
    [...apiKeysKeys.all(orgId), 'list', filters] as const,
};

/**
 * List the active org's API keys. The api returns the full set in one
 * response (no pagination on this surface), already sorted server-side;
 * the card sorts defensively regardless.
 */
export function useApiKeysList(
  filters: ApiKeysListFilters,
): UseQueryResult<ApiKey[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: apiKeysKeys.list(orgId, filters),
    queryFn: () => listApiKeys({ includeRevoked: filters.includeRevoked }),
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/**
 * Revoke an API key, then invalidate the whole api-keys cluster so both
 * the active-only and include-revoked lists reflect the new state. The
 * caller (the card) owns the success/error toasts so the copy stays
 * co-located with its i18n namespace.
 */
export function useRevokeApiKey(): UseMutationResult<void, Error, string> {
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (id: string) => revokeApiKey(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: apiKeysKeys.all(orgId),
      });
    },
  });
}
