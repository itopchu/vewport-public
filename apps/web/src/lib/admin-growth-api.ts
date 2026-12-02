import type { AdminGrowthFunnel } from '@vewport/shared-types';
import { apiGet } from './api-client';

/**
 * Admin Growth API client.
 *
 * Mirrors the read-only route on `AdminController`
 * (`GET /admin/growth/funnel`): a cross-org acquisition → activation
 * snapshot — signups by first-touch channel, the activation-milestone rate,
 * the weekly-active-fleets north-star, and a free-vs-paid split per channel.
 *
 * Platform-level, gated upstream by `SystemRoleGuard` (SUPER_ADMIN). The
 * `{ success, data }` envelope is unwrapped by {@link apiGet}, so this
 * resolves directly to the funnel payload.
 */
export function getGrowthFunnel(): Promise<AdminGrowthFunnel> {
  return apiGet<AdminGrowthFunnel>('/admin/growth/funnel');
}
