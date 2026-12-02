import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { OrgPlan } from '@vewport/shared-types';
import type {
  DomainAccessMode,
  OnboardingProfile,
  OrganizationAttribution,
  OrganizationBusinessProfile,
} from '@vewport/shared-types';
import { Membership } from './membership.entity';

export interface OrganizationBranding {
  logoUrl?: string;
  primaryColor?: string;
  secondaryColor?: string;
  customDomain?: string;
}

export interface OrganizationLimits {
  maxScreens: number;
  maxStorage: number;
  maxDesigns: number;
  /**
   * Session 7.3 Track A — per-org cap on the number of saved live-preview
   * recordings that can sit in `live_preview_recordings`. Counted regardless
   * of status (a `pending` row already burns a quota slot, since it has
   * either reserved an S3 key or is about to). Existing orgs (rows that
   * pre-date this column) are tolerated by `defaultLimitsFor` falling back
   * to the per-plan default.
   */
  maxPreviewRecordings: number;
}

@Entity('organizations')
export class Organization {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ length: 255 })
  name!: string;

  @Index({ unique: true })
  @Column({ length: 100, unique: true })
  slug!: string;

  @Column({ type: 'jsonb', nullable: true })
  branding!: OrganizationBranding | null;

  @Column({ type: 'enum', enum: OrgPlan, default: OrgPlan.FREE })
  plan!: OrgPlan;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  settings!: Record<string, unknown>;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  limits!: OrganizationLimits;

  /**
   * Optional "business account" identity — billing email, VAT/tax id, legal
   * entity name, industry, company size, and postal address (migration
   * 1720400000000). One additive nullable JSONB column: NULL until the owner
   * fills it in, and every inner field is independently nullable so a partial
   * profile is valid. Owner-editable via PATCH /v1/organizations/me.
   */
  @Column({ name: 'business_profile', type: 'jsonb', nullable: true })
  businessProfile!: OrganizationBusinessProfile | null;

  // Billing — Phase 5 Track C.
  @Column({ name: 'stripe_customer_id', type: 'text', nullable: true })
  stripeCustomerId!: string | null;

  @Column({ name: 'stripe_subscription_id', type: 'text', nullable: true })
  stripeSubscriptionId!: string | null;

  @Column({ name: 'stripe_price_id', type: 'text', nullable: true })
  stripePriceId!: string | null;

  /**
   * Paid screen-units. For CUSTOM this is the whole screen count (each unit
   * is 1 screen + 5 GB, bound together). For named tiers it is 0 — they are
   * fixed bundles with no per-screen overage (more capacity = upgrade /
   * switch to CUSTOM). Retained from the legacy add-on for back-compat.
   */
  @Column({ name: 'screen_addon_quantity', type: 'int', default: 0 })
  screenAddonQuantity!: number;

  /**
   * DORMANT (ADR-174, 2026-07-22): seats are removed — team membership is
   * unlimited on every plan and nothing reads or writes this column any
   * more. The column is retained per the two-phase DB rule; a migration to
   * drop it is deferred to a later wave. Do not reintroduce reads/writes.
   */
  @Column({ name: 'seat_addon_quantity', type: 'int', default: 0 })
  seatAddonQuantity!: number;

  /**
   * For a FREE org: when the 1-month complimentary period ends. After this
   * instant playback locks (content preserved) and dashboard mutations are
   * refused until the org upgrades. The original or staff-set deadline is
   * retained on paid plans, where it does not restrict paid access. NULL is
   * derived from `createdAt + 1 month` (see `resolveFreeExpiresAt`); stopping
   * paid hosting never grants another complimentary period.
   */
  @Column({ name: 'free_expires_at', type: 'timestamptz', nullable: true })
  freeExpiresAt!: Date | null;

  /**
   * Subscription-stop data retention. When a paid subscription is fully
   * cancelled (Stripe `customer.subscription.deleted`, i.e. the paid
   * period has elapsed) this is stamped to now + 90 days. The daily
   * `OrganizationRetentionService` purges the org's *content* (designs,
   * playlists, screens, schedules, media, recordings) once it passes —
   * the account, org row, memberships and billing history are kept.
   * Re-subscribing before the deadline clears it (the countdown stops).
   */
  @Column({ name: 'content_purge_at', type: 'timestamptz', nullable: true })
  contentPurgeAt!: Date | null;

  /** Set once the retention purge has run; prevents re-purging. */
  @Column({ name: 'content_purged_at', type: 'timestamptz', nullable: true })
  contentPurgedAt!: Date | null;

  /**
   * Dunning grace (migration 1721000000000). Stamped when Stripe first
   * reports the subscription past-due / a payment failed. While set the org
   * KEEPS its paid plan and limits for BILLING_DUNNING_GRACE_DAYS; the
   * hourly grace sweep escalates emails and finally downgrades to FREE once
   * the window lapses. Cleared on `invoice.paid`, on the subscription
   * returning to active/trialing, and by the sweep's own downgrade.
   */
  @Column({ name: 'past_due_since', type: 'timestamptz', nullable: true })
  pastDueSince!: Date | null;

  /**
   * Progress through the dunning email sequence for the CURRENT past-due
   * episode: 0 = none, 1 = payment-failed notice sent, 2 = day-7 reminder
   * sent, 3 = final warning sent. Reset to 0 whenever `pastDueSince` clears.
   */
  @Column({ name: 'dunning_stage', type: 'smallint', default: 0 })
  dunningStage!: number;

  /** DB-rotated billing compare token; an explicit change signals a canonical acknowledgement. */
  @Column({ name: 'billing_dunning_epoch', type: 'uuid', default: () => 'gen_random_uuid()', insert: false })
  billingDunningEpoch!: string;

  /**
   * Screen-quota grace (migration 1721000000000). Stamped when the org's
   * non-sample screen count first exceeds its effective plan limit (e.g.
   * after a dunning downgrade). After SCREEN_QUOTA_GRACE_DAYS the grace
   * sweep disables the newest excess screens (never sample screens) through
   * the normal screen-update path so connected players black out
   * immediately. Cleared once the org is back at/under its limit.
   */
  @Column({ name: 'screen_quota_exceeded_since', type: 'timestamptz', nullable: true })
  screenQuotaExceededSince!: Date | null;

  /**
   * Platform-moderation suspension (migration 1721100000000). Stamped by a
   * SUPER_ADMIN via the admin console; while set, TenantGuard refuses EVERY
   * org-scoped request (reads included, 403 ORG_SUSPENDED) and the org's
   * screens black out. NULL ⇒ not suspended.
   */
  @Column({ name: 'suspended_at', type: 'timestamptz', nullable: true })
  suspendedAt!: Date | null;

  /**
   * Staff-internal suspension reason recorded with the suspension. NEVER
   * surfaced to the suspended operator (the 403 body is generic) — it lives
   * in the admin console + platform audit trail only.
   */
  @Column({ name: 'suspended_reason', type: 'text', nullable: true })
  suspendedReason!: string | null;

  // First-run onboarding (migration 1719600000000). The welcome questionnaire
  // is shown once per org to the OWNER while `onboardingCompletedAt` is NULL;
  // completing OR skipping it stamps the timestamp so it never re-fires.
  @Column({ name: 'onboarding_completed_at', type: 'timestamptz', nullable: true })
  onboardingCompletedAt!: Date | null;

  /** The three welcome answers (use-case / goal / screen-scale), or NULL if skipped. */
  @Column({ name: 'onboarding_profile', type: 'jsonb', nullable: true })
  onboardingProfile!: OnboardingProfile | null;

  /**
   * When the tailored sample workspace was seeded, or NULL if never (skipped,
   * or seeding was declined). Seeded records carry `is_sample = true` and are
   * excluded from plan-limit counting + storage usage; clearing them does not
   * reset this stamp (it records that seeding happened, not that it persists).
   */
  @Column({ name: 'sample_content_seeded_at', type: 'timestamptz', nullable: true })
  sampleContentSeededAt!: Date | null;

  // Growth & attribution (migration 1719800000000).

  /**
   * First-touch attribution captured on the marketing site and persisted at
   * signup — utm_* / referrer / landing path / ad-click ids. First-touch wins
   * (never overwritten) so the original channel survives. NULL for direct /
   * pre-existing orgs. Indexed on `attribution->>'utm_source'` for CAC rollups.
   */
  @Column({ name: 'attribution', type: 'jsonb', nullable: true })
  attribution!: OrganizationAttribution | null;

  /**
   * This org's own referral code, minted lazily the first time the owner opens
   * the referrals page (NULL until then). Partial-unique across orgs.
   */
  @Column({ name: 'referral_code', type: 'varchar', length: 16, nullable: true })
  referralCode!: string | null;

  /** The org that referred this one (if any) — set once at signup, never changed. */
  @Column({ name: 'referred_by_org_id', type: 'uuid', nullable: true })
  referredByOrgId!: string | null;

  /**
   * Referral give-get storage perk (migration 1723100000000): extra storage
   * earned through the referral program, in MB (repo convention: 1 GB =
   * 1000 MB, matching the PLAN_LIMITS / CUSTOM storage math). Incremented by
   * the referral reward sweep for PAID orgs (+1000 per qualified referral;
   * FREE orgs get a free-period extension instead) and read by
   * `effectiveLimitsFor`, which adds it to the plan's computed `maxStorage`
   * on every finite plan. Org-level and plan-independent — it survives plan
   * changes, dunning downgrades, and billing's `limits` jsonb snapshot
   * writes (different column; the snapshot is never read by enforcement).
   */
  @Column({ name: 'referral_storage_bonus_mb', type: 'int', default: 0 })
  referralStorageBonusMb!: number;

  /**
   * Org-wide pairing lock DEFAULT (migration 1721200000000, pairing-redesign
   * P2.3; semantics revised by ADR 175). When `true`, self-service screen
   * pairing (generate code / bind / confirm) is refused with 403 for EVERY
   * dashboard role — ADR 175 removed the former "restrict pairing to owners"
   * arm, so the OWNER lifts the lock instead of bypassing it; only a platform
   * SUPER_ADMIN bypasses (regulatory access). A screen can override the org
   * default via the tri-state `screens.pairing_locked`
   * (migration 1723900000000): screen `true`/`false` wins, NULL inherits this
   * flag. `false` (the default, and the value on every pre-existing row)
   * leaves pairing open. Toggled OWNER-only via PATCH /v1/organizations/me.
   */
  @Column({
    name: 'disable_self_service_pairing',
    type: 'boolean',
    default: false,
  })
  disableSelfServicePairing!: boolean;

  /**
   * Optional disconnect PIN (migration 1721400000000, pairing-redesign P2.4).
   * When set, the on-device disconnect button must collect the PIN and the
   * server verify it (`POST /v1/player/verify-disconnect-pin`) before a screen
   * unpairs. Stores ONLY a bcrypt hash (cost 12, salted + slow — see
   * `OrganizationsService.updateMe`; NOT sha256 — this docblock previously
   * misstated the scheme) — the plaintext PIN is never persisted, logged, or
   * returned. NULL ⇒ no PIN set (the default, and the value on every
   * pre-existing row): the disconnect button unpairs immediately. This is the
   * org-level DEFAULT — a screen-level override
   * (`screens.disconnect_pin_hash`, ADR 175) takes precedence when set.
   * Set/cleared OWNER-only via PATCH /v1/organizations/me.
   */
  @Column({
    name: 'disconnect_pin_hash',
    type: 'varchar',
    length: 128,
    nullable: true,
  })
  disconnectPinHash!: string | null;

  /**
   * Org-level schedule-gap default content (migration 1724500000000, ADR 181
   * follow-up). The playlist a screen falls back to when it would otherwise
   * render NOTHING — no winning schedule AND no assigned `current_playlist_id`
   * (the resolver's terminal "nothing assigned" state). It fills ONLY that true
   * gap: an active schedule (incl. a SLEEP window), an assigned+resolvable
   * currentPlaylistId, an emergency override, and a disabled/moderated/suspended
   * blackout all win above it (`ScreensService.resolveScreenContentCore`
   * evaluates them first). NULL (the default, and the value on every
   * pre-existing row) preserves the prior blank-on-gap behaviour.
   *
   * A bare uuid column (NOT a `@ManyToOne` relation), modeled like
   * `screens.current_playlist_id`; the FK (→ `playlists`, ON DELETE SET NULL)
   * lives in the migration. The FK carries no org component, so
   * `OrganizationsService.updateMe` org-scopes the playlist existence check
   * before writing (Rule 6). Set/cleared OWNER-only via PATCH
   * /v1/organizations/me.
   */
  @Index('IDX_organizations_default_content_playlist_id')
  @Column({
    name: 'default_content_playlist_id',
    type: 'uuid',
    nullable: true,
  })
  defaultContentPlaylistId!: string | null;

  /**
   * Invitation access-policy mode (migration 1724000000000, ADR 176;
   * SECURITY.md I-34). Gates ONLY the membership-adding invitation paths
   * (`MembersService.invite` + invite accept) — never registration, OAuth
   * org-assignment, or SAML JIT (I-21 owns that gate). `off` (the default and
   * the value on every pre-existing row) = no restriction; `allowlist` /
   * `blocklist` consult `organization_access_rules` and the org's VERIFIED
   * domains. Both modes are INERT while the org has zero verified domains.
   * Managed OWNER/ADMIN via `PATCH /v1/organizations/me/access-policy` —
   * the same tier as the domain CRUD it builds on.
   */
  @Column({
    name: 'domain_access_mode',
    type: 'varchar',
    length: 16,
    default: 'off',
  })
  domainAccessMode!: DomainAccessMode;

  /**
   * Cheap dormancy signal — stamped (at most once/day) on meaningful dashboard
   * activity. Drives the opt-out-able `dormant_checkin` lifecycle campaign.
   */
  @Column({ name: 'last_active_at', type: 'timestamptz', nullable: true })
  lastActiveAt!: Date | null;

  /**
   * Stamped exactly once when the org reaches its activation milestone — the
   * first non-sample screen playing real content. Gates referral-reward
   * qualification and feature-education eligibility; powers the activation
   * funnel in the admin Growth tab.
   */
  @Column({ name: 'activation_milestone_at', type: 'timestamptz', nullable: true })
  activationMilestoneAt!: Date | null;

  /**
   * Reserved PLATFORM organization marker (migration 1724700000000, ADR 186).
   * TRUE on exactly one row — the member-less infrastructure org that OWNS
   * platform-scoped content (today: the global-font copies a SUPER_ADMIN
   * promotes), so such content survives the deletion of the customer org it came
   * from. A partial UNIQUE index enforces the "at most one" so the API can
   * compile the id in as `PLATFORM_ORG_ID`.
   *
   * It is NOT a customer: no memberships (so no user token can ever resolve to
   * it and no tenant-guarded route can reach it), and it is excluded from the
   * admin org picker and the growth activation denominator. The billing /
   * dunning / retention / preview-quota sweeps skip it without special-casing —
   * each filters on a stamped timestamp column that is NULL here. `false` on
   * every other row, including every pre-existing one.
   */
  @Column({ name: 'is_platform', type: 'boolean', default: false })
  isPlatform!: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  @OneToMany(() => Membership, (m) => m.organization)
  memberships!: Membership[];
}
