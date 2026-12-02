'use client';

/**
 * P1 #1 — TanStack-Query data hooks for the Settings → Alerts cluster
 * (notification rules).
 *
 * Replaces the bespoke `useEffect` + local `useState` fetch loop that
 * `AlertsSettingsCard` previously carried. Reads go through {@link useQuery},
 * writes through {@link useMutation} with cache invalidation on the cluster
 * root key.
 *
 * The query key always includes the active organization id so switching
 * orgs (or `queryClient.clear()` in the dashboard shell) cleanly refetches
 * the right tenant's rules. The `/notification-rules` REST surface is
 * unpaginated — it resolves to a flat `NotificationRule[]` — so a single
 * `useQuery` is the right shape (no infinite/meta paging).
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { NotificationRule } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import {
  createNotificationRule,
  deleteNotificationRule,
  listNotificationRules,
  updateNotificationRule,
  type CreateNotificationRuleInput,
  type UpdateNotificationRuleInput,
} from '@/lib/notification-rules-api';

/**
 * Query-key factory. `all` is the cluster root every mutation invalidates;
 * `list`/`detail` derive from it. The active org id participates in every
 * key so an org switch (and the shell's `queryClient.clear()`) refetches
 * cleanly without manual cross-key bookkeeping.
 */
const alertRulesKeys = {
  all: (orgId: string | null) => ['alert-rules', orgId] as const,
  list: (orgId: string | null) => [...alertRulesKeys.all(orgId), 'list'] as const,
  detail: (orgId: string | null, id: string) =>
    [...alertRulesKeys.all(orgId), 'detail', id] as const,
};

/** Lists every notification rule for the active organization. */
export function useAlertRulesList(): UseQueryResult<NotificationRule[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: alertRulesKeys.list(orgId),
    queryFn: () => listNotificationRules(),
    enabled: !!orgId,
    staleTime: 30_000,
  });
}

/** Variables for the update mutation: the rule id plus a partial patch. */
export interface UpdateAlertRuleVariables {
  id: string;
  input: UpdateNotificationRuleInput;
}

/**
 * Creates a notification rule, then invalidates the cluster so the list
 * refetches with the new rule. Toasts are owned by the calling component
 * (it threads create vs. update through a single submit handler).
 */
export function useCreateAlertRule(): UseMutationResult<
  NotificationRule,
  Error,
  CreateNotificationRuleInput
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (input: CreateNotificationRuleInput) =>
      createNotificationRule(input),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: alertRulesKeys.all(orgId) });
    },
  });
}

/** Updates a notification rule (partial), then invalidates the cluster. */
export function useUpdateAlertRule(): UseMutationResult<
  NotificationRule,
  Error,
  UpdateAlertRuleVariables
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: ({ id, input }: UpdateAlertRuleVariables) =>
      updateNotificationRule(id, input),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: alertRulesKeys.all(orgId) });
    },
  });
}

/** Deletes a notification rule, then invalidates the cluster. */
export function useDeleteAlertRule(): UseMutationResult<void, Error, string> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useMutation({
    mutationFn: (id: string) => deleteNotificationRule(id),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: alertRulesKeys.all(orgId) });
    },
  });
}
