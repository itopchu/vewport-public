/**
 * First-run onboarding — the "welcome" questionnaire a new org owner answers
 * once, and the tailored sample workspace it seeds.
 *
 * The flow (web `WelcomeDialog`): the owner picks a use-case, a primary goal,
 * and a rough screen count; the API then seeds a small set of EDITABLE sample
 * Designs → Compositions → Playlist → Screen matched to those answers and
 * CAPPED to the org's plan. Every seeded record carries `isSample = true`, is
 * badged "Sample" in the UI, is excluded from plan-limit counting + storage
 * usage (so it never blocks the owner's real content), and can be removed in
 * one click ("Clear samples").
 *
 * Keep this file in lockstep with:
 *  - apps/api  · OnboardingModule (state/complete/clear-samples/skip)
 *  - apps/api  · sample-content catalog (one entry per use-case × goal)
 *  - apps/web  · WelcomeDialog + useOnboarding hooks + onboarding-api client
 *  - docs/FEATURE_MAP.md · onboarding row (Rule 11 — update on any change here)
 */

/** What the org primarily runs — maps onto the seeded template category. */
export enum OnboardingUseCase {
  RETAIL = 'retail',
  HOSPITALITY = 'hospitality',
  OFFICE = 'office',
  HEALTHCARE = 'healthcare',
  EDUCATION = 'education',
  EVENTS = 'events',
  OTHER = 'other',
}

/** The primary job the screens do — tunes which sample designs are seeded. */
export enum OnboardingGoal {
  MENUS = 'menus',
  PROMOTIONS = 'promotions',
  WAYFINDING = 'wayfinding',
  INTERNAL_COMMS = 'internal_comms',
  ANNOUNCEMENTS = 'announcements',
}

/**
 * Rough fleet size. Personalises copy + tour emphasis; the actual seeded
 * screen count is still hard-capped to the plan's `maxScreens`, never to this.
 */
export enum OnboardingScreenScale {
  ONE = 'one',
  SMALL = 'small', // 2–5
  MEDIUM = 'medium', // 6–20
  LARGE = 'large', // 20+
}

/**
 * Which path the owner chose at the end of the welcome questionnaire:
 *   - `samples`     — seed the tailored sample workspace, then browse (nav tour).
 *   - `own_guided`  — seed nothing; launch the guided build walkthrough that
 *     coaches the owner through creating their first real content.
 *   - `both`        — seed the samples AND launch the guided build (the samples
 *     are there to reference while building).
 *   - `none`        — seed nothing and launch nothing: the owner explicitly
 *     opted out of samples AND guidance and lands straight on the dashboard.
 *     Distinct from skipping the welcome — the answers ARE recorded.
 *
 * Maps onto the existing `seedSamples` boolean for the API seed decision
 * (`samples`/`both` → seed, `own_guided`/`none` → don't) and onto the
 * client-side tour handoff (`own_guided`/`both` → guided-build,
 * `samples` → nav, `none` → no tour).
 */
export type OnboardingContentSource = 'samples' | 'own_guided' | 'both' | 'none';

/** The welcome answers, stored on `organizations.onboarding_profile`. */
export interface OnboardingProfile {
  useCase: OnboardingUseCase;
  /**
   * The PRIMARY job (the first goal picked). Kept as the single-value field
   * older profile blobs and downstream readers (Growth segmentation) already
   * use; always equals `goals[0]` when `goals` is present.
   */
  goal: OnboardingGoal;
  /**
   * Every job the owner picked on the (multi-select) goal step, in pick
   * order. Optional + additive on the jsonb column: older blobs read back
   * `undefined`, which consumers must treat as `[goal]`.
   */
  goals?: OnboardingGoal[];
  screenScale: OnboardingScreenScale;
  /**
   * The content-source path the owner chose on the final welcome step.
   * Optional + additive (the column is jsonb, so no migration): older blobs
   * and clients that never set it read back `undefined`. Persisted so the
   * Growth dashboard can segment seed-vs-build adoption.
   */
  contentSource?: OnboardingContentSource;
}

/** Count of each kind of record created by a seed run (for the result toast). */
export interface SeededSampleSummary {
  /** Media-library assets seeded (the brand images + the demo video embed). */
  media: number;
  designs: number;
  compositions: number;
  playlists: number;
  screens: number;
  /** Video walls seeded (the self-showcase "Welcome video wall"). */
  videoWalls: number;
}

/**
 * How many sample records were ADOPTED (promoted to real, `isSample = false`)
 * rather than deleted during a "Clear samples" run. Adoption is the
 * "adopt-on-reference" rule: a sample Composition the owner wove into a REAL
 * playlist — or a sample Design placed in a REAL composition — is kept and
 * promoted instead of destroyed (which would either break a real playlist via
 * the RESTRICT FK, or silently strip a real composition's design via the
 * CASCADE FK). Counts are 0 on a pristine seed that was never edited into real
 * content. Playlists/screens are never adopted (they have no inbound RESTRICT
 * reference from real content), so this summary only tracks designs +
 * compositions.
 */
export interface AdoptedSampleSummary {
  /**
   * Sample MEDIA assets adopted (promoted to real) because their id appears in
   * a NON-sample composition's placements (media/embed/stream) or audioTrack —
   * deleting them would dangle that real composition's reference.
   */
  media: number;
  designs: number;
  compositions: number;
}

/**
 * Current onboarding state for the active org — what `GET /v1/onboarding/state`
 * returns and what the web launcher reads to decide whether to open the dialog.
 */
export interface OnboardingState {
  /** True once the owner has completed (or explicitly skipped) the welcome. */
  completed: boolean;
  completedAt: string | null;
  /** The answers, or null if not completed / skipped without answering. */
  profile: OnboardingProfile | null;
  /** When sample content was last seeded, or null if never. */
  sampleContentSeededAt: string | null;
  /**
   * How many `isSample` records currently exist across the org. Drives the
   * dismissible "You're viewing sample content — Clear samples" banner; the
   * banner hides at 0 (cleared, or seeding was skipped).
   */
  sampleContentCount: number;
}

/** Result of `POST /v1/onboarding/complete`. */
export interface CompleteOnboardingResult {
  state: OnboardingState;
  /** What was seeded, or null when the owner chose not to seed samples. */
  seeded: SeededSampleSummary | null;
}

/**
 * Result of `POST /v1/onboarding/widget-showcase` — the OWNER-only, IDEMPOTENT
 * on-demand seed of a sample playlist that demonstrates every widget kind (one
 * 1920×1080 design per WIDGET_KINDS entry, each wrapped in an auto-composition,
 * all looped on one `isSample` playlist). A
 * second call REPLACES the prior showcase rather than duplicating it. The seed
 * creates no media/screens/video-walls, so those counts are always 0 in
 * {@link SeededSampleSummary}.
 */
export interface WidgetShowcaseResult {
  /** Refreshed onboarding state (sampleContentCount now includes the showcase). */
  state: OnboardingState;
  /** Counts of what was (re)created — designs / compositions / playlists only. */
  seeded: SeededSampleSummary;
  /** Id of the (re)created showcase playlist, so the UI can deep-link to it. */
  playlistId: string;
}

/** Result of `POST /v1/onboarding/clear-samples`. */
export interface ClearSamplesResult {
  state: OnboardingState;
  /** How many records were deleted, by kind. */
  removed: SeededSampleSummary;
  /**
   * How many sample records were ADOPTED (kept + promoted to real) instead of
   * deleted because they were referenced by real content. Optional + additive
   * so older clients ignore it; absent ⇒ treat as zero adopted.
   */
  adopted?: AdoptedSampleSummary;
}

/**
 * Count of every CONTENT record removed by a "Clear workspace" run, by kind.
 * Unlike {@link SeededSampleSummary} this covers the whole content surface
 * (real + sample alike) — a full content reset, not just the seeded showcase.
 * Config the reset deliberately KEEPS (members, plan, API keys, webhooks, SSO,
 * pending invites, alert rules, billing/growth history) is never counted here.
 */
export interface ClearWorkspaceSummary {
  /** Media-library assets removed (their bucket objects are swept best-effort). */
  media: number;
  designs: number;
  compositions: number;
  playlists: number;
  screens: number;
  videoWalls: number;
  schedules: number;
  screenGroups: number;
  /** Org-authored design templates removed (system templates are untouched). */
  templates: number;
  /** Live-preview recordings removed. */
  recordings: number;
}

/**
 * Result of `POST /v1/onboarding/clear-workspace` — the OWNER-only content
 * reset that wipes everything the org has made and returns it to the
 * fresh-newcomer state (onboarding re-armed; the welcome questionnaire + sample
 * offer reappear). The returned {@link OnboardingState} therefore has
 * `completed: false` and `sampleContentCount: 0`.
 */
export interface ClearWorkspaceResult {
  state: OnboardingState;
  /** How many content records were deleted, by kind. */
  removed: ClearWorkspaceSummary;
}

/**
 * Which optional features the org has ACTUALLY used — what
 * `GET /v1/onboarding/feature-usage` returns.
 *
 * This exists so contextual tips can be shown only while the feature they
 * teach is still unused. A tip that keeps advertising a tool the operator
 * already uses daily is noise, and noise trains people to ignore the tip
 * surface entirely.
 *
 * Every flag is a cheap `EXISTS` probe scoped to the org — never a count, and
 * never a payload. Deliberately server-side: the designs LIST endpoint
 * excludes `animationData` for performance, so a client cannot answer
 * `animations` on its own without refetching every design in full.
 *
 * Flags are additive — a new tip adds a flag here rather than inventing its
 * own probe.
 */
export interface FeatureUsage {
  /** At least one schedule rule exists. */
  schedules: boolean;
  /** At least one screen group exists. */
  screenGroups: boolean;
  /** At least one design carries animation data. */
  animations: boolean;
  /** At least one video wall exists. */
  videoWalls: boolean;
}
