'use client';

/**
 * P1 #1 — TanStack Query migration for the `billing` cluster.
 *
 * Billing is a deliberately "careful" cluster: the subscription is
 * org-scoped, but `billingStore` doubles as cross-component coordination
 * state for the global UpgradePrompt modal (`upgradePrompt`, `suggestedPlan`).
 * We therefore migrate ONLY the data fetches (subscription + invoices) to
 * TanStack Query, and leave `billingStore` in place as the upgrade-prompt
 * coordination store. (The legacy named-tier screen add-on mutation was
 * removed when named tiers became fixed bundles — extra capacity is now an
 * upgrade or the self-serve Custom checkout.)
 *
 * Every query key includes the active org id (read off `authStore`) so an org
 * switch invalidates automatically and the `queryClient.clear()` already wired
 * into the dashboard shell is sufficient to flush the previous org's billing
 * data.
 */

import { useQuery } from '@tanstack/react-query';
import type {
  BillingInvoice,
  BillingSubscription,
  SoftwareRightsSnapshot,
  SoftwareHostingStatus,
} from '@vewport/shared-types';
import { OrgRole } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { fetchInvoices, fetchSubscription, fetchSoftwareRights, fetchSoftwareHostingStatus } from '@/lib/billing-api';

/**
 * Query-key factory. `all` is the cluster root used for blanket
 * invalidation; the leaf keys narrow to the subscription and invoice reads.
 * `orgId` is folded into every key so switching orgs yields disjoint caches.
 */
// Internal query-key factory — used only within this module's own hooks;
// not exported (mirrors teamKeys' documented rationale in useTeam.ts).
const billingKeys = {
  all: (orgId: string | null) => ['billing', orgId] as const,
  subscription: (orgId: string | null) =>
    [...billingKeys.all(orgId), 'subscription'] as const,
  invoices: (orgId: string | null) =>
    [...billingKeys.all(orgId), 'invoices'] as const,
};

/** Resolve installation rights before showing any legacy plan or upgrade copy. */
export function useSoftwareRights() {
  const orgId = useAuthStore(s => s.activeOrgId);
  const userId = useAuthStore(s => s.user?.id ?? null);
  const accessToken = useAuthStore(s => s.accessToken);
  return useQuery<SoftwareRightsSnapshot, Error>({
    queryKey: [...billingKeys.all(orgId), 'software-rights', userId],
    queryFn: ({ signal }) => fetchSoftwareRights(signal, orgId && userId ? { organizationId: orgId, userId } : undefined),
    enabled: Boolean(orgId && userId && accessToken), retry: 1,
    staleTime: 60_000,
  });
}

/** Database hosting metadata is billing-role-only and never probes Stripe. */
export function useSoftwareHostingStatus(enabled = true) {
  const orgId = useAuthStore(s => s.activeOrgId);
  const userId = useAuthStore(s => s.user?.id ?? null);
  const accessToken = useAuthStore(s => s.accessToken);
  const role = useAuthStore(s => s.organizations.find(org => org.id === s.activeOrgId)?.role);
  const permitted = role === OrgRole.OWNER || role === OrgRole.ADMIN;
  return useQuery<SoftwareHostingStatus, Error>({
    queryKey: [...billingKeys.all(orgId), 'software-hosting-status', userId],
    queryFn: ({ signal }) => fetchSoftwareHostingStatus(signal, orgId && userId ? { organizationId: orgId, userId } : undefined),
    enabled: Boolean(enabled && permitted && orgId && userId && accessToken), retry: 1,
    staleTime: 60_000,
  });
}

/**
 * Active subscription for the current org. `enabled` is gated on a non-null
 * org id so the query never fires before auth has resolved an active org.
 */
export function useSubscription() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<BillingSubscription, Error>({
    queryKey: billingKeys.subscription(orgId),
    queryFn: () => fetchSubscription(),
    enabled: !!orgId,
  });
}

/**
 * Invoice history for the current org. Same org-gating as the subscription
 * query; failures here are non-fatal to the page (the table renders an empty
 * state), so callers surface the loading flag but generally ignore the error.
 */
export function useInvoices() {
  const orgId = useAuthStore((s) => s.activeOrgId);
  return useQuery<BillingInvoice[], Error>({
    queryKey: billingKeys.invoices(orgId),
    queryFn: () => fetchInvoices(),
    enabled: !!orgId,
  });
}
