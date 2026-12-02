import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { KioskOrder, KioskOrderStatus } from '@vewport/shared-types';
import {
  listKioskOrders,
  updateKioskOrderStatus,
  type ListOrdersParams,
} from '@/lib/kiosk-api';
import { useAuthStore } from '@/stores/authStore';

export const kioskOrdersKeys = {
  all: (orgId: string | null, siteId: string | null) =>
    ['kiosk-orders', orgId, siteId] as const,
  list: (orgId: string | null, siteId: string | null, params: ListOrdersParams) =>
    [...kioskOrdersKeys.all(orgId, siteId), 'list', params] as const,
};

/**
 * Live order feed for the KDS/CFD board. The dashboard socket
 * (`useKioskActivity`) invalidates this on every `kiosk:activity` event so the
 * board reflects new orders without a refetch; the `refetchInterval` is only a
 * fallback for a dropped socket.
 */
export function useKioskOrdersQuery(
  params: ListOrdersParams = {},
): UseQueryResult<KioskOrder[], Error> {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  return useQuery({
    queryKey: kioskOrdersKeys.list(orgId, siteId, params),
    queryFn: () => listKioskOrders(params),
    enabled: !!orgId,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

export function useUpdateKioskOrderStatus() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  const siteId = useAuthStore((s) => s.activeSiteId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: KioskOrderStatus }) =>
      updateKioskOrderStatus(id, status),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: kioskOrdersKeys.all(orgId, siteId) }),
  });
}
