/**
 * Growth, attribution & lifecycle contracts — shared by the API, the web
 * dashboard, and the marketing site.
 *
 * Three concerns live here:
 *  1. ATTRIBUTION — where a workspace came from (utm_* / referrer / ad-click
 *     ids), captured first-touch on the marketing site and persisted on the
 *     organization at signup. Powers CAC-by-channel in the admin Growth tab.
 *  2. EMAIL CONSENT & PREFERENCES — the per-user marketing-email opt-in state
 *     and the category toggles the preference center exposes. Transactional
 *     email (verification, reset, invites, security, account/billing status)
 *     is NEVER gated by this and is intentionally absent from the category set.
 *  3. REFERRALS — the ethical give-get advocacy loop: a code per org, an
 *     attribution row at signup, and a reward granted only once the referred
 *     org genuinely activates.
 *
 * Keep in lockstep with:
 *  - apps/api · migration 1719800000000-GrowthAttributionAndConsent
 *  - apps/api · Organization / User entities (column names mirror these shapes)
 *  - apps/api · LifecycleModule + ReferralsModule
 *  - apps/web · email-prefs / referrals API clients + UI
 *  - apps/marketing · attribution capture (lib/attribution.ts)
 */

// ─────────────────────────────────────────────────────────────────────────────
// Attribution
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Raw attribution captured on the marketing site at first touch and forwarded
 * to the register call. Every field is optional — a direct/organic visit
 * yields an (almost) empty object. Lengths are bounded server-side
 * (utm_* / ids ≤ 255, referrer/landingPath ≤ 2048) to match the DTO + columns.
 */
export interface AttributionInput {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  /** document.referrer at first touch (may be cross-site). */
  referrer?: string;
  /** Path of the first marketing page the visitor landed on. */
  landingPath?: string;
  /** Google Ads click id. */
  gclid?: string;
  /** Meta (Facebook) click id. */
  fbclid?: string;
}

/**
 * The attribution blob stored on `organizations.attribution`. First-touch wins:
 * once set it is not overwritten, so the *original* channel is preserved even
 * if the user bounces around before signing up.
 */
export interface OrganizationAttribution extends AttributionInput {
  /** ISO-8601 instant the attribution was first captured (at signup). */
  capturedAt: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Email consent & preferences
// ─────────────────────────────────────────────────────────────────────────────

/** How the marketing-email opt-in was obtained — audit trail for GDPR/PECR. */
export type MarketingConsentSource =
  | 'signup'
  | 'preference_center'
  | 'double_opt_in';

/**
 * The opt-in categories the preference center exposes. Transactional email is
 * deliberately NOT a category here — it is always delivered and never carries
 * marketing CTAs. Account/billing status notices (e.g. the free-period
 * countdown that warns content is about to lock) are treated as transactional
 * by the campaign catalog so a marketing unsubscribe never silently drops them.
 */
export enum EmailPreferenceCategory {
  /** Product news, feature education, occasional tips. */
  PRODUCT = 'product',
  /** Onboarding / activation nudges and dormant re-engagement. */
  LIFECYCLE = 'lifecycle',
  /** Referral-program messages. */
  REFERRAL = 'referral',
}

/** Per-category on/off map. Absent key = the category default (all default on once consented). */
export type EmailPreferences = Partial<Record<EmailPreferenceCategory, boolean>>;

/** What `GET /v1/me/email-preferences` returns and the preference UI renders. */
export interface EmailPreferenceState {
  /** True once the user has explicitly opted into any marketing email. */
  marketingConsent: boolean;
  marketingConsentAt: string | null;
  marketingConsentSource: MarketingConsentSource | null;
  /** Hard opt-out — supersedes everything below when set. */
  unsubscribedAt: string | null;
  /** Soft "snooze all product email until" instant, or null. */
  pausedUntil: string | null;
  /** Effective per-category toggles. */
  categories: Record<EmailPreferenceCategory, boolean>;
}

/** Body of `PATCH /v1/me/email-preferences`. */
export interface UpdateEmailPreferencesInput {
  categories?: Partial<Record<EmailPreferenceCategory, boolean>>;
  /** Snooze all product email for this many days (1–90), or 0 to clear a snooze. */
  pauseDays?: number;
  /** Hard unsubscribe from all marketing email. */
  unsubscribeAll?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// Referrals
// ─────────────────────────────────────────────────────────────────────────────

/** Lifecycle of a single referral. Reward is granted only on QUALIFIED → REWARDED. */
export enum ReferralStatus {
  /** Referred org signed up but has not yet activated. */
  PENDING = 'pending',
  /** Referred org reached its activation milestone — reward is due. */
  QUALIFIED = 'qualified',
  /** Reward granted to both sides. */
  REWARDED = 'rewarded',
  /** Disqualified (self-referral, abuse, or cap reached). */
  VOID = 'void',
}

/**
 * The non-monetary perk granted to each side when a referral qualifies.
 * `amount` is denominated by `kind`: calendar months for
 * `free_period_months` (FREE orgs — complimentary-period extension), MB for
 * `storage_mb` (paid orgs — accumulated on
 * `organizations.referral_storage_bonus_mb`; repo convention 1 GB = 1000 MB,
 * so the standard grant is 1000).
 */
export interface ReferralReward {
  kind: 'free_period_months' | 'storage_mb';
  amount: number;
}

/** A single referral as seen by the referring org. */
export interface ReferralSummary {
  id: string;
  status: ReferralStatus;
  createdAt: string;
  qualifiedAt: string | null;
  rewardedAt: string | null;
  reward: ReferralReward | null;
}

/** What `GET /v1/referrals` returns and the referrals page renders. */
export interface ReferralState {
  /** The org's own share code (minted lazily on first view). */
  code: string;
  /** Absolute share URL (marketing site + `?ref=` token). */
  shareUrl: string;
  /** Referrals this org has made. */
  referrals: ReferralSummary[];
  /** How many have been rewarded vs the program cap. */
  rewardedCount: number;
  maxRewards: number;
}
