import type { ReferralState } from '@vewport/shared-types';
import { apiGet } from './api-client';

/**
 * Referral program API client.
 *
 * Mirrors the org-scoped read route on `ReferralsController`
 * (`GET /v1/referrals`): the active org's own share code + link, the referrals
 * it has made (each with its reward status), and the rewarded-vs-cap counter.
 * The org's code is minted server-side on the first call. Owner/admin only,
 * gated upstream by `RolesGuard`. The `{ success, data }` envelope is unwrapped
 * by {@link apiGet}, so this resolves directly to the {@link ReferralState}.
 *
 * The `apiBaseUrl` already carries the `/v1` prefix, so the path here is the
 * bare `/referrals` (the same convention every other web API client uses, e.g.
 * `/billing/usage`, `/admin/growth/funnel`).
 */
export function getReferralState(): Promise<ReferralState> {
  return apiGet<ReferralState>('/referrals');
}
