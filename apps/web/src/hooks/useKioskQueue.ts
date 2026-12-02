import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { QueueTicket, QueueTicketStatus } from '@vewport/shared-types';
import {
  callNextQueueTicket,
  listKioskQueueTickets,
  updateQueueTicketStatus,
} from '@/lib/kiosk-api';
import { useAuthStore } from '@/stores/authStore';

export const kioskQueueKeys = {
  all: (orgId: string | null, siteId: string | null) =>
    ['kiosk-queue', orgId, siteId] as const,
  list: (
    orgId: string | null,
    siteId: string | null,
    screenId: string | undefined,
  ) =>
    [...kioskQueueKeys.all(orgId, siteId), 'list', screenId ?? '__all__'] as const,
};

/**
 * Active now-serving tickets (WAITING/CALLED) for the operator's queue panel.
 * Like the order feed, invalidated live by `useKioskActivity`; the poll is a
 * fallback only.
 */
export function useKioskQueueQuery(
  screenId?: string,
): UseQueryResult<QueueTicket[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  return useQuery({
    queryKey: kioskQueueKeys.list(orgId, siteId, screenId),
    queryFn: () => listKioskQueueTickets(screenId),
    enabled: !!orgId,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

export function useCallNextTicket() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (screenId?: string) => callNextQueueTicket(screenId),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: kioskQueueKeys.all(orgId, siteId) }),
  });
}

export function useUpdateQueueTicketStatus() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: QueueTicketStatus }) =>
      updateQueueTicketStatus(id, status),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: kioskQueueKeys.all(orgId, siteId) }),
  });
}
