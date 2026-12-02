/**
 * Admin Growth-funnel contracts — the read-only shape behind
 * `GET /v1/admin/growth/funnel` and the admin console's "Growth" tab.
 *
 * Platform-level (SUPER_ADMIN), NOT org-scoped: these are cross-org roll-ups
 * the platform owner reads to watch acquisition → activation. Gated upstream
 * by `SystemRoleGuard`, exactly like the platform audit log.
 *
 * Kept deliberately separate from `growth.ts` (which carries the per-org
 * attribution / consent / referral contracts) so the two growth workstreams
 * never collide on a shared file.
 *
 * Keep in lockstep with:
 *  - apps/api · AdminGrowthService (the aggregation queries)
 *  - apps/api · AdminController `GET growth/funnel`
 *  - apps/web · admin-growth-api.ts + the GrowthTab component
 */

/**
 * Signups grouped by acquisition channel. `source` is the first-touch
 * `utm_source` captured at signup, or the literal `'direct'` when an org
 * carries no attribution (direct / organic / pre-attribution rows).
 */
export interface GrowthSignupsByChannel {
  source: string;
  count: number;
}

/**
 * Per-channel free-vs-paid split. `paid` counts every org NOT on the FREE
 * plan (Starter / Professional / Custom and any legacy paid tier); `free`
 * counts FREE-plan orgs. `total` is `free + paid` for that source.
 */
export interface GrowthFreeVsPaidByChannel {
  source: string;
  free: number;
  paid: number;
  total: number;
}

/**
 * The activation milestone roll-up. An org is "activated" once it has
 * recorded its first real play on a non-sample screen — i.e. its
 * `activation_milestone_at` is set.
 */
export interface GrowthActivation {
  /** Every organization on the platform. */
  totalOrgs: number;
  /** Orgs whose `activation_milestone_at` is set. */
  activatedOrgs: number;
  /**
   * `activatedOrgs / totalOrgs`, rounded to a whole percentage (0–100).
   * `0` when there are no orgs.
   */
  activationRate: number;
}

/**
 * The full Growth-funnel payload. The "north-star" metric is
 * {@link weeklyActiveFleets} — distinct organizations that played content on
 * at least one screen in the trailing 7 days.
 */
export interface AdminGrowthFunnel {
  /** Signups by first-touch channel, busiest channel first. */
  signupsByChannel: GrowthSignupsByChannel[];
  /** Activation-milestone roll-up. */
  activation: GrowthActivation;
  /**
   * North-star: distinct orgs with ≥1 play event in the trailing 7 days.
   */
  weeklyActiveFleets: number;
  /** Free-vs-paid split per acquisition channel, busiest channel first. */
  freeVsPaidByChannel: GrowthFreeVsPaidByChannel[];
  /** ISO-8601 instant this snapshot was computed. */
  generatedAt: string;
}
