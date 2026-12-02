import { BillingPlan } from '@vewport/shared-types';

/**
 * Catalog key union for the `billing.subscriptionStatus.*` namespace.
 * Maps from Stripe's snake_case status strings + a synthetic `free`
 * sentinel used when the plan is `FREE` (no Stripe subscription at all).
 */
export type SubscriptionStatusKey =
  | 'active'
  | 'pastDue'
  | 'unpaid'
  | 'canceled'
  | 'incomplete'
  | 'incompleteExpired'
  | 'trialing'
  | 'paused'
  | 'free';

/**
 * Resolves the Stripe subscription status string + the active plan into
 * a stable catalog key. A `FREE` plan always maps to `free` so the
 * "Free tier" copy wins over an inherited Stripe status. An empty /
 * unknown status on a paid plan falls back to `active` — the same
 * "entitled but billing-not-wired" reading as the pre-i18n code.
 */
export function subscriptionStatusKey(
  stripeStatus: string | null | undefined,
  plan: BillingPlan,
): SubscriptionStatusKey {
  if (plan === BillingPlan.FREE) return 'free';
  if (!stripeStatus) return 'active';
  switch (stripeStatus) {
    case 'active':
      return 'active';
    case 'past_due':
      return 'pastDue';
    case 'unpaid':
      return 'unpaid';
    case 'canceled':
      return 'canceled';
    case 'incomplete':
      return 'incomplete';
    case 'incomplete_expired':
      return 'incompleteExpired';
    case 'trialing':
      return 'trialing';
    case 'paused':
      return 'paused';
    default:
      return 'active';
  }
}

/**
 * Catalog key union for the `billing.invoiceStatus.*` namespace. Matches
 * the five Stripe invoice statuses we surface in the invoice table.
 */
export type InvoiceStatusKey =
  | 'draft'
  | 'open'
  | 'paid'
  | 'void'
  | 'uncollectible';

/**
 * Resolves the Stripe invoice status string into a stable catalog key.
 * Unknown values fall back to `open` (the most neutral "in progress"
 * label) rather than rendering a raw enum string.
 */
export function invoiceStatusKey(
  stripeStatus: string | null | undefined,
): InvoiceStatusKey {
  switch (stripeStatus) {
    case 'draft':
      return 'draft';
    case 'open':
      return 'open';
    case 'paid':
      return 'paid';
    case 'void':
      return 'void';
    case 'uncollectible':
      return 'uncollectible';
    default:
      return 'open';
  }
}

/**
 * Suffix key for the `billing.upgradePrompt.body*` and `description*`
 * catalog families. The 3 supported limit kinds map to one suffix each;
 * anything else collapses to `Screens` so we never render an empty
 * upgrade prompt.
 */
export type PlanLimitKindKey = 'Screens' | 'Storage' | 'Designs';

/**
 * Resolves a `PlanLimitError.kind` string into the suffix used to build
 * the catalog key (e.g. `bodyScreens`, `descriptionStorage`). The
 * `previewRecordings` kind is mapped to `Storage` because, under the new
 * model, recordings are unlimited and only ever bounded by the shared
 * storage cap — so a recording-quota response reuses the storage copy.
 */
export function planLimitKindKey(kind: string): PlanLimitKindKey {
  switch (kind) {
    case 'screens':
      return 'Screens';
    case 'storageBytes':
    case 'previewRecordings':
      return 'Storage';
    case 'designs':
      return 'Designs';
    default:
      return 'Screens';
  }
}

/**
 * Catalog key for the `billing.plans.<id>.name` namespace — also the
 * authoritative source of truth for plan-name strings used in CTAs and
 * the comparison-matrix column headers.
 *
 * `enterprise` is retained ONLY so a legacy `organizations.plan = enterprise`
 * row (no longer sold) still resolves to a name — it falls back to the Custom
 * catalog name, which is the closest live equivalent.
 */
export type PlanNameKey = 'free' | 'starter' | 'professional' | 'custom';

/**
 * Resolves a `BillingPlan` enum value into its catalog key. Kept as an
 * exhaustive switch so the TypeScript compiler enforces coverage if
 * the `BillingPlan` enum gains a new tier. The deprecated `ENTERPRISE`
 * tier maps to the `custom` catalog key (no `enterprise.*` strings
 * remain after the four-package rewrite).
 */
export function planNameKey(plan: BillingPlan): PlanNameKey {
  switch (plan) {
    case BillingPlan.FREE:
      return 'free';
    case BillingPlan.STARTER:
      return 'starter';
    case BillingPlan.PROFESSIONAL:
      return 'professional';
    case BillingPlan.CUSTOM:
      return 'custom';
    case BillingPlan.ENTERPRISE:
      return 'custom';
  }
}
