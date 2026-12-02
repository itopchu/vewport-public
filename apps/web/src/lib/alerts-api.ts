import type {
  ActiveAlertsResponse,
  AlertBroadcastSummary,
  BroadcastAlertRequest,
} from '@vewport/shared-types';
import { apiGet, apiPost } from './api-client';

/**
 * P2 — Emergency Alert API wrappers. `apiGet`/`apiPost` unwrap the `{ data }`
 * envelope, so these return the inner shapes directly.
 */

/** Fire an org-level emergency broadcast (priority-0 takeover + auto-restore). */
export function broadcastAlert(
  payload: BroadcastAlertRequest,
): Promise<AlertBroadcastSummary> {
  return apiPost<AlertBroadcastSummary>('/alerts/broadcast', payload);
}

/** The org's currently-active alerts (drives the sticky banner). */
export function getActiveAlerts(): Promise<ActiveAlertsResponse> {
  return apiGet<ActiveAlertsResponse>('/alerts/active');
}

/** Clear one alert and restore prior content on the screens it holds. */
export function clearAlert(id: string): Promise<AlertBroadcastSummary> {
  return apiPost<AlertBroadcastSummary>(`/alerts/${id}/clear`, {});
}

/** Clear EVERY active alert (the "clear all" panic action). */
export function clearAllAlerts(): Promise<{ cleared: number }> {
  return apiPost<{ cleared: number }>('/alerts/clear', {});
}
