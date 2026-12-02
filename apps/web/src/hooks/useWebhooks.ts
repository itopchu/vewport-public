'use client';

/**
 * P1 #1 — TanStack Query hooks for the Settings → Webhooks cluster.
 *
 * Replaces the imperative `useEffect → listWebhookEndpoints →
 * webhooksStore.setEndpoints` fetch that previously lived inside
 * {@link WebhooksSettingsCard}. The query owns the read lifecycle
 * (loading / error / refetch / staleness) while the existing
 * {@link useWebhooksStore} stays as the rendered source-of-truth so the
 * create/edit dialog's direct `upsertEndpoint` writes keep updating the
 * list instantly without a round-trip.
 *
 * Org-keying: every key embeds the active org id (from `useAuthStore`)
 * so switching orgs gives a distinct cache entry. The dashboard layout
 * additionally calls `queryClient.clear()` + `resetDomainStores()` on an
 * org switch, so stale cross-tenant data can never render.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import type {
  WebhookEndpoint,
  WebhookEventType,
  WebhookTestResponse,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import {
  deleteWebhookEndpoint,
  listWebhookEndpoints,
  sendWebhookTest,
} from '@/lib/webhooks-api';
import { useWebhooksStore } from '@/stores/webhooksStore';

/**
 * Query-key factory for the webhooks cluster. `orgId` is always the first
 * varying segment after the namespace so an org switch produces a fresh
 * cache entry and `queryClient.clear()` in the dashboard layout is a
 * sufficient teardown.
 */
const webhooksKeys = {
  all: (orgId: string | null) => ['webhook-endpoints', orgId] as const,
  list: (orgId: string | null) =>
    [...webhooksKeys.all(orgId), 'list'] as const,
};

/**
 * Lists the active org's webhook endpoints.
 *
 * On every successful fetch the result is mirrored into
 * {@link useWebhooksStore} so the card (and the create/edit dialog that
 * writes to the same store) share one rendered source. Gated on a
 * non-empty `activeOrgId`.
 */
export function useWebhookEndpointsList(): UseQueryResult<
  WebhookEndpoint[],
  Error
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const setEndpoints = useWebhooksStore((s) => s.setEndpoints);

  return useQuery({
    queryKey: webhooksKeys.list(orgId),
    queryFn: async (): Promise<WebhookEndpoint[]> => {
      const rows = await listWebhookEndpoints();
      // Keep the store — read by WebhookEndpointDialog's upsert flow — in
      // sync with the authoritative server list.
      setEndpoints(rows);
      return rows;
    },
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/**
 * Deletes a webhook endpoint.
 *
 * Removes the row from the store immediately (mirroring the create/edit
 * dialog's optimistic local writes) and invalidates the cluster root key
 * so the next read reconciles with the server. Mirrors the recordings
 * page's `deleteMut` shape, but toast strings are owned by the caller so
 * the card keeps full control of its i18n.
 */
export function useDeleteWebhookEndpoint(): UseMutationResult<
  void,
  Error,
  string
> {
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  const removeEndpoint = useWebhooksStore((s) => s.removeEndpoint);

  return useMutation({
    mutationFn: (id: string): Promise<void> => deleteWebhookEndpoint(id),
    onSuccess: async (_data, id): Promise<void> => {
      removeEndpoint(id);
      await queryClient.invalidateQueries({
        queryKey: webhooksKeys.all(orgId),
      });
    },
  });
}

/**
 * Sends a test event to an endpoint.
 *
 * A test send doesn't mutate the endpoint list, so there's no
 * invalidation — but it's modelled as a mutation for consistent pending
 * state. Defaults to the synthetic `ping` event when no type is given.
 */
export function useSendWebhookTest(): UseMutationResult<
  WebhookTestResponse,
  Error,
  { id: string; eventType?: WebhookEventType }
> {
  return useMutation({
    mutationFn: ({
      id,
      eventType,
    }: {
      id: string;
      eventType?: WebhookEventType;
    }): Promise<WebhookTestResponse> => sendWebhookTest(id, eventType),
  });
}
