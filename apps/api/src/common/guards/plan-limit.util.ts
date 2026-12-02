import { BillingPlan, OrgPlan } from '@vewport/shared-types';

/**
 * Pure plan-mapping helpers used to build the `PlanLimitError` upgrade-prompt
 * payload. Extracted out of `limits.guard.ts` so any service that throws the
 * SAME structured payload (the paired-display gate in ScreenQuotaService) can
 * import them WITHOUT importing the guard — and so ScreenQuotaService, which
 * the guard itself injects, does not form an import cycle back through the
 * guard.
 */

/**
 * Maps the API-side `OrgPlan` onto the client-side `BillingPlan` surface.
 * OrgPlan.BUSINESS is a legacy tier that the billing UX collapses into
 * PROFESSIONAL so upgrade prompts always point the user at one of the four
 * billing-supported SKUs.
 */
export function toBillingPlan(plan: OrgPlan): BillingPlan {
  switch (plan) {
    case OrgPlan.FREE:
      return BillingPlan.FREE;
    case OrgPlan.STARTER:
      return BillingPlan.STARTER;
    case OrgPlan.PROFESSIONAL:
    case OrgPlan.BUSINESS:
      return BillingPlan.PROFESSIONAL;
    case OrgPlan.CUSTOM:
      return BillingPlan.CUSTOM;
    case OrgPlan.ENTERPRISE:
      return BillingPlan.ENTERPRISE;
    default: {
      // Exhaustiveness guard. If OrgPlan gains a new member, this branch
      // turns into a TS compile error before shipping.
      const _exhaustive: never = plan;
      return BillingPlan.FREE;
    }
  }
}

/**
 * Suggests the next upgrade tier for a given plan. Used to populate the
 * `upgradePath` field on the error payload so the UI can deep-link to
 * `/billing?suggested=<plan>` with a sensible default.
 */
export function nextTierFor(plan: BillingPlan): BillingPlan {
  switch (plan) {
    case BillingPlan.FREE:
      return BillingPlan.STARTER;
    case BillingPlan.STARTER:
      return BillingPlan.PROFESSIONAL;
    case BillingPlan.PROFESSIONAL:
      return BillingPlan.CUSTOM;
    case BillingPlan.CUSTOM:
    case BillingPlan.ENTERPRISE:
      return BillingPlan.CUSTOM;
    default: {
      const _exhaustive: never = plan;
      return BillingPlan.STARTER;
    }
  }
}
