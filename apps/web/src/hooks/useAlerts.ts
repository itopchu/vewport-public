'use client';

/**
 * P2 — Emergency Alert data hooks (TanStack Query). Mirrors the screens cluster:
 * every key embeds `activeOrgId` so an org switch (which clears the cache in the
 * dashboard layout) can never serve another org's alerts. The active-alerts
 * query's PRIMARY update path is the `/dashboard` socket's `alerts:changed`
 * event (`useScreensSocket`'s `onAlertsChanged` handler invalidates
 * `alertsKeys.active(orgId)` the moment an alert is broadcast/cleared/
 * auto-restored). `refetchInterval` below is a 60s FALLBACK for a dropped
 * socket only (PERFORMANCE_PLAN 4.1 web) — down from the prior 15s tight poll.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import type {
  ActiveAlertsResponse,
  AlertBroadcastSummary,
  BroadcastAlertRequest,
} from '@vewport/shared-types';
import {
  broadcastAlert,
  clearAlert,
  clearAllAlerts,
  getActiveAlerts,
} from '@/lib/alerts-api';
import { ApiError } from '@/lib/api-client';
import { useAuthStore } from '@/stores/authStore';

export const alertsKeys = {
  all: (orgId: string | null) => ['alerts', orgId] as const,
  active: (orgId: string | null) => [...alertsKeys.all(orgId), 'active'] as const,
};

/**
 * Active alerts for the org. Socket-invalidated on every `alerts:changed`
 * event; `refetchInterval` is only the 60s fallback for a dropped socket.
 */
export function useActiveAlertsQuery(): UseQueryResult<
  ActiveAlertsResponse,
  Error
> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery({
    queryKey: alertsKeys.active(orgId),
    queryFn: getActiveAlerts,
    enabled: !!orgId,
    staleTime: 10_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

/** Fire an emergency broadcast. Invalidates the active list on success. */
export function useBroadcastAlertMutation(): UseMutationResult<
  AlertBroadcastSummary,
  ApiError,
  BroadcastAlertRequest
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  const t = useTranslations('alerts');
  return useMutation({
    mutationFn: (payload: BroadcastAlertRequest) => broadcastAlert(payload),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: alertsKeys.active(orgId) });
      notify.success(t('toast.sent', { count: data.screenCount }));
    },
    onError: (err: ApiError) => {
      notify.error(t('toast.failed', { error: err.message }));
    },
  });
}

/** Clear one active alert (restores prior content). */
export function useClearAlertMutation(): UseMutationResult<
  AlertBroadcastSummary,
  ApiError,
  string
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  const t = useTranslations('alerts');
  return useMutation({
    mutationFn: (id: string) => clearAlert(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: alertsKeys.active(orgId) });
      notify.success(t('toast.cleared'));
    },
    onError: (err: ApiError) => {
      notify.error(err.message);
    },
  });
}

/** Clear every active alert at once. */
export function useClearAllAlertsMutation(): UseMutationResult<
  { cleared: number },
  ApiError,
  void
> {
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  const t = useTranslations('alerts');
  return useMutation({
    mutationFn: () => clearAllAlerts(),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: alertsKeys.active(orgId) });
      notify.success(t('toast.clearedAll', { count: data.cleared }));
    },
    onError: (err: ApiError) => {
      notify.error(err.message);
    },
  });
}
