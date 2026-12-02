import type { UsageSnapshot } from '@vewport/shared-types';
import { apiGet } from './api-client';

/**
 * Fetches the read-only usage snapshot (screens / storage) for the
 * active organization. Powers the gentle in-app "approaching limit" nudge —
 * it is informational only and never blocks anything. Org-scoped server-side
 * (the X-Org-Id header is attached by {@link apiGet}); visible to every org
 * member, not just owners/admins.
 */
export async function getBillingUsage(): Promise<UsageSnapshot> {
  return apiGet<UsageSnapshot>('/billing/usage');
}
