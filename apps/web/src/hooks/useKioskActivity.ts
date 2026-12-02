'use client';

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Socket } from 'socket.io-client';
import {
  KIOSK_ACTIVITY_EVENT,
  type KioskActivityEvent,
} from '@vewport/shared-types';
import { acquireDashboardSocket } from '@/lib/dashboard-socket';
import { useAuthStore } from '@/stores/authStore';
import { kioskOrdersKeys } from '@/hooks/useKioskOrders';
import { kioskQueueKeys } from '@/hooks/useKioskQueue';

const LOG_PREFIX = '[kiosk-ws]';
/** Cap the in-memory activity feed so a busy kiosk can't grow it unbounded. */
const MAX_FEED = 40;

function isKioskActivityEvent(value: unknown): value is KioskActivityEvent {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  if (typeof r['screenId'] !== 'string') return false;
  if (typeof r['siteId'] !== 'string') return false;
  if (typeof r['action'] !== 'string') return false;
  if (typeof r['at'] !== 'string') return false;
  if (typeof r['summary'] !== 'string') return false;
  if (r['orderId'] !== undefined && typeof r['orderId'] !== 'string') return false;
  if (r['queueNumber'] !== undefined && typeof r['queueNumber'] !== 'number') {
    return false;
  }
  return true;
}

/**
 * Subscribe to the org's live `kiosk:activity` stream on the `/dashboard`
 * namespace. Every interaction the server fans out (order submitted, queue
 * called, tap, …) invalidates the order + queue queries so the KDS/CFD board
 * updates without a refetch, and is appended to a bounded rolling feed the
 * page can render.
 *
 * Shares the dashboard socket singleton via `acquireDashboardSocket` (the same
 * connection `useScreensSocket` uses), so this adds a listener, never a second
 * authenticated socket.
 */
export function useKioskActivity(): { feed: KioskActivityEvent[] } {
  const accessToken = useAuthStore((s) => s.accessToken);
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const activeSiteId = useAuthStore((s) => s.activeSiteId);
  const queryClient = useQueryClient();
  const [feed, setFeed] = useState<KioskActivityEvent[]>([]);

  useEffect(() => {
    if (!accessToken || !activeOrgId) return;

    const acquired = acquireDashboardSocket(accessToken, activeOrgId);
    const socket: Socket = acquired.socket;

    const onActivity = (payload: unknown): void => {
      if (!isKioskActivityEvent(payload)) {
        // eslint-disable-next-line no-console
        console.debug(LOG_PREFIX + ' ignoring malformed kiosk:activity', {
          payload,
        });
        return;
      }
      setFeed((prev) => [payload, ...prev].slice(0, MAX_FEED));
      // The board only renders the active site's rows; skip invalidating when
      // an event belongs to another site (the cache key embeds `activeSiteId`).
      if (activeSiteId !== null && payload.siteId !== activeSiteId) return;
      void queryClient.invalidateQueries({
        queryKey: kioskOrdersKeys.all(activeOrgId, activeSiteId),
      });
      void queryClient.invalidateQueries({
        queryKey: kioskQueueKeys.all(activeOrgId, activeSiteId),
      });
    };

    socket.on(KIOSK_ACTIVITY_EVENT, onActivity);

    return () => {
      socket.off(KIOSK_ACTIVITY_EVENT, onActivity);
      acquired.release();
    };
  }, [accessToken, activeOrgId, activeSiteId, queryClient]);

  return { feed };
}
