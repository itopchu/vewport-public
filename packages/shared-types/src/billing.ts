/**
 * Billing domain types shared between API, web, and smoke tests.
 *
 * NOTE: The `BillingPlan` enum is the canonical client-side plan enum.
 * The API's `OrgPlan` (@vewport/shared-types/enums) includes a legacy
 * `BUSINESS` tier that predates the billing tracks — the two are NOT
 * interchangeable. Helpers in the billing service map between them.
 */

export enum BillingPlan {
  FREE = 'free',
  STARTER = 'starter',
  PROFESSIONAL = 'professional',
  /**
   * Build-your-own self-serve tier billed by quantity: €5 per screen-unit
   * (each carries 1 screen + 5 GB, bound together). Its limits are derived
   * from the purchased quantities, not a fixed table. Team membership is
   * unlimited on every tier (ADR-174 — seats removed).
   */
  CUSTOM = 'custom',
  /** @deprecated Legacy tier — no longer sold; retained for back-compat. */
  ENTERPRISE = 'enterprise',
}

/**
 * The €/month unit prices for the Custom build-your-own tier. The single
 * source of truth for the on-page calculator math AND the API-side quote
 * validation. Screens and storage are bound: one screen-unit is one screen
 * plus {@link CUSTOM_STORAGE_GB_PER_SCREEN} GB — they are never sold apart.
 * There is no per-seat price: team membership is unlimited (ADR-174).
 */
export const CUSTOM_PRICING = {
  /** €/month for one screen-unit (1 screen + 5 GB). */
  screenUnitEur: 5,
} as const;

/** GB of storage bundled into every Custom screen-unit. */
export const CUSTOM_STORAGE_GB_PER_SCREEN = 5;

export type BillingSubscriptionStatus =
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'canceled'
  | 'unpaid'
  | 'incomplete';

export interface BillingCheckoutSession {
  id: string;
  url: string;
  priceId: string;
}

export interface BillingSubscription {
  plan: BillingPlan;
  status: BillingSubscriptionStatus | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  stripeCustomerId: string | null;
  priceId: string | null;
  /**
   * Paid screen-units. For Custom this is the whole screen count (each unit
   * = 1 screen + 5 GB). For the legacy named-tier screen add-on it was the
   * overage count; named tiers no longer sell overage, so it is 0 there.
   */
  screenAddonQuantity: number;
  /**
   * For a FREE org: ISO timestamp when the 1-month free period ends, after
   * which playback is locked (content preserved) until the org upgrades.
   * `null` on any paid plan.
   */
  freeExpiresAt: string | null;
  /** True when `plan === free` and `freeExpiresAt` is in the past. */
  freeExpired: boolean;
  /**
   * Dunning grace. ISO timestamp of when the subscription first went
   * past-due (a payment failed). While set the org keeps its paid plan and
   * limits until {@link graceDeadline}; `null` when payments are healthy.
   */
  pastDueSince: string | null;
  /**
   * ISO timestamp when the dunning grace window lapses (`pastDueSince` +
   * the server-configured grace days) and the org is downgraded to FREE if
   * the payment still hasn't gone through. `null` when not past-due.
   */
  graceDeadline: string | null;
}

/**
 * A self-serve Custom checkout request: N screen-units (each 1 screen + 5 GB).
 * The API recomputes the price + line-item quantities server-side from
 * {@link CUSTOM_PRICING}; the client value is advisory only.
 */
export interface CustomCheckoutRequest {
  /** Number of screen-units (≥ 1). Each = 1 screen + 5 GB. */
  screens: number;
}

/** Error code the API returns when a FREE org's 1-month period has lapsed. */
export const FREE_PERIOD_EXPIRED_CODE = 'FREE_PERIOD_EXPIRED' as const;

export interface FreePeriodExpiredError {
  code: typeof FREE_PERIOD_EXPIRED_CODE;
  freeExpiresAt: string;
  upgradePath: string;
}

export interface BillingInvoice {
  id: string;
  stripeInvoiceId: string;
  number: string | null;
  amountDue: number;
  amountPaid: number;
  currency: string;
  status: string;
  created: string;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
}

export type PlanLimitKind =
  | 'screens'
  | 'storageBytes'
  | 'designs'
  | 'previewRecordings';

export interface PlanLimitError {
  code: 'PLAN_LIMIT_EXCEEDED';
  limit: number;
  current: number;
  plan: BillingPlan;
  kind: PlanLimitKind;
  upgradePath: string;
}

export const PLAN_LIMIT_ERROR_CODE = 'PLAN_LIMIT_EXCEEDED' as const;

/**
 * The two quota kinds surfaced by the read-only usage snapshot
 * (`GET /v1/billing/usage`). Deliberately a SMALLER set than
 * {@link PlanLimitKind}: under the four-package model only screens and
 * storage are metered — designs / recordings / team members are unlimited
 * on every plan (ADR-174 removed seats) — so the in-app "approaching
 * limit" nudge only reasons about these two.
 */
export type UsageKind = 'screens' | 'storageBytes';

/**
 * One quota's current consumption for an org. Reported, never enforced —
 * this is the data the gentle in-app expansion nudge reads. It mirrors the
 * exact counting the `LimitsGuard` uses (non-sample screens, true storage
 * footprint) but NEVER throws on an over-limit reading; it simply reports it.
 */
export interface UsageSnapshotItem {
  /** Which quota this row describes. */
  kind: UsageKind;
  /** Current usage in the kind's native unit (count, or bytes for storage). */
  current: number;
  /**
   * The plan cap in the same unit. `Number.MAX_SAFE_INTEGER` is the
   * "unlimited" sentinel — consumers MUST treat any value at/above it as
   * unbounded and render no percentage / no nudge.
   */
  limit: number;
  /**
   * Integer 0–100 fill percentage. `0` when the limit is unlimited (the
   * sentinel), so an unbounded quota never trips the ≥ 80% nudge. May read
   * ≥ 100 when genuinely over-limit — the nudge band logic clamps its own
   * display; this stays the honest figure.
   */
  pct: number;
}

/** The full per-org usage snapshot: exactly one item per {@link UsageKind}. */
export type UsageSnapshot = UsageSnapshotItem[];
