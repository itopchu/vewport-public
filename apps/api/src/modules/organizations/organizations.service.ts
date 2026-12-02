import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Redis } from 'ioredis';
import { In, Repository } from 'typeorm';
import {
  CUSTOM_STORAGE_GB_PER_SCREEN,
  OrgPlan,
  OrgRole,
  type OrganizationBusinessProfile,
} from '@vewport/shared-types';
import * as bcrypt from 'bcryptjs';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import {
  AuthPairCacheService,
  type AuthPairSnapshot,
} from '../../common/auth-pair/auth-pair-cache.service';
import { bumpOrgConfigEpoch } from '../screens/services/player-config-etag-cache.service';
import {
  Organization,
  OrganizationLimits,
} from './entities/organization.entity';
import { Membership } from './entities/membership.entity';
import { Playlist } from '../playlists/entities/playlist.entity';
import type { SoftwareRightsService } from '../../common/limits/software-rights.service';

/** A cap that the enforcement path treats as "no limit" (short-circuits). */
const UNLIMITED = Number.MAX_SAFE_INTEGER;

/**
 * Every PAID plan includes 1 bonus screen on top of its nominal cap — the
 * free-tier screen carries over when an org upgrades, so nobody loses the
 * screen they started with (nominal X is advertised; enforcement and every
 * usage surface deliver X+1). FREE is excluded by definition; an unlimited
 * cap (BUSINESS/ENTERPRISE, or an admin override set to unlimited) is
 * excluded because MAX_SAFE_INTEGER + 1 is unsafe and meaningless. The bonus
 * applies AFTER admin overrides merge, so the rule stays uniform: any paid
 * plan's computed nominal screens + 1. `defaultLimitsFor` /
 * `getEffectivePlanLimits` stay NOMINAL — the admin console shows and edits
 * base numbers; the bonus layers on only in {@link effectiveLimitsFor}.
 */
const PAID_PLAN_SCREEN_BONUS = 1;

/**
 * Apply the paid-plan screen bonus to a fully-computed limits object.
 * Screens only — storage is untouched (a CUSTOM org's storage stays
 * derived from the PURCHASED screen-units; the bonus screen grants 0 GB).
 */
function withPaidScreenBonus(
  plan: OrgPlan,
  limits: OrganizationLimits,
): OrganizationLimits {
  if (plan === OrgPlan.FREE) return limits;
  if (limits.maxScreens >= UNLIMITED) return limits;
  return { ...limits, maxScreens: limits.maxScreens + PAID_PLAN_SCREEN_BONUS };
}

/**
 * Apply the org's referral give-get storage perk (`referral_storage_bonus_mb`,
 * MB — repo convention 1 GB = 1000 MB) to a fully-computed limits object.
 * Storage only, and completely independent of {@link withPaidScreenBonus}
 * (screens vs storage — the two bonuses never interact and stack freely).
 * Plan-independent by design: the perk was earned, so it survives plan
 * changes and dunning downgrades; an UNLIMITED storage cap is left untouched
 * (MAX_SAFE_INTEGER + N is unsafe and meaningless). Negative / garbage column
 * values clamp to 0.
 */
function withReferralStorageBonus(
  bonusMb: number | null | undefined,
  limits: OrganizationLimits,
): OrganizationLimits {
  const truncated = Math.trunc(bonusMb ?? 0);
  const bonus = Number.isFinite(truncated) ? Math.max(0, truncated) : 0;
  if (bonus === 0) return limits;
  if (limits.maxStorage >= UNLIMITED) return limits;
  return { ...limits, maxStorage: limits.maxStorage + bonus };
}

/**
 * Fixed per-plan limits. The product now enforces only TWO real limits —
 * screens and storage (MB). `maxDesigns` and `maxPreviewRecordings` are
 * UNLIMITED on every plan: how much content an org can hold is governed
 * purely by the storage byte budget (which now counts the structural
 * design/composition/playlist/video-wall/recording bytes — see
 * StorageUsageService), and there are no tool/feature limits anywhere.
 * Team membership is UNLIMITED on every plan (ADR-174 — seats removed).
 *
 * CUSTOM is intentionally NOT fixed here — its limits are derived from the
 * purchased quantities by {@link effectiveLimitsFor}. The row below is only a
 * safe floor for a CUSTOM org that has no paid units yet.
 */
const PLAN_LIMITS: Record<OrgPlan, OrganizationLimits> = {
  [OrgPlan.FREE]: {
    maxScreens: 1,
    maxStorage: 100, // MB
    maxDesigns: UNLIMITED,
    maxPreviewRecordings: UNLIMITED,
  },
  [OrgPlan.STARTER]: {
    maxScreens: 3,
    maxStorage: 5_000, // 5 GB
    maxDesigns: UNLIMITED,
    maxPreviewRecordings: UNLIMITED,
  },
  [OrgPlan.PROFESSIONAL]: {
    maxScreens: 10,
    maxStorage: 50_000, // 50 GB
    maxDesigns: UNLIMITED,
    maxPreviewRecordings: UNLIMITED,
  },
  [OrgPlan.CUSTOM]: {
    // Placeholder floor; real caps come from effectiveLimitsFor(quantities).
    maxScreens: 0,
    maxStorage: 0,
    maxDesigns: UNLIMITED,
    maxPreviewRecordings: UNLIMITED,
  },
  [OrgPlan.BUSINESS]: {
    // Legacy tier — no longer sold; treat as unlimited so historical rows
    // keep working until migrated.
    maxScreens: UNLIMITED,
    maxStorage: UNLIMITED,
    maxDesigns: UNLIMITED,
    maxPreviewRecordings: UNLIMITED,
  },
  [OrgPlan.ENTERPRISE]: {
    maxScreens: UNLIMITED,
    maxStorage: UNLIMITED,
    maxDesigns: UNLIMITED,
    maxPreviewRecordings: UNLIMITED,
  },
};

/**
 * Runtime plan-limit overrides set by the super-admin console
 * (PlatformSettingsService loads them at boot / on edit). Empty by
 * default, so `defaultLimitsFor` is byte-identical to PLAN_LIMITS until
 * an admin changes something. The constant always stays the
 * seed/fallback — a missing/partial override can never yield an
 * undefined limit, keeping the enforcement path safe and synchronous.
 */
let planLimitOverrides: Partial<Record<OrgPlan, Partial<OrganizationLimits>>> =
  {};

export function setPlanLimitOverrides(
  overrides: Partial<Record<OrgPlan, Partial<OrganizationLimits>>> | null,
): void {
  planLimitOverrides = overrides ?? {};
}

export function defaultLimitsFor(plan: OrgPlan): OrganizationLimits {
  return { ...PLAN_LIMITS[plan], ...(planLimitOverrides[plan] ?? {}) };
}

/** Effective limits for every plan (seed merged with admin overrides). */
export function getEffectivePlanLimits(): Record<OrgPlan, OrganizationLimits> {
  const out = {} as Record<OrgPlan, OrganizationLimits>;
  for (const plan of Object.keys(PLAN_LIMITS) as OrgPlan[]) {
    out[plan] = defaultLimitsFor(plan);
  }
  return out;
}

/** The subset of an org row {@link effectiveLimitsFor} needs. */
export type LimitsOrgInput = {
  plan: OrgPlan;
  screenAddonQuantity: number;
  /**
   * Referral give-get storage perk in MB (`referral_storage_bonus_mb`).
   * Optional so partial callers / legacy rows read as 0 (no bonus).
   */
  referralStorageBonusMb?: number;
};

/**
 * The org's REAL limits.
 *
 * For named/legacy plans this is the fixed {@link PLAN_LIMITS} table (merged
 * with any admin overrides). Named tiers no longer sell per-screen overage —
 * more capacity means upgrading or switching to CUSTOM — so the screen add-on
 * does NOT extend a named tier's cap.
 *
 * For CUSTOM the limits are derived entirely from the purchased quantities:
 * each €5 screen-unit grants 1 screen + {@link CUSTOM_STORAGE_GB_PER_SCREEN}
 * GB (screens and storage are bound, never sold apart). Garbage/negative
 * quantities clamp to 0.
 *
 * Finally, every paid plan with a finite cap receives
 * {@link PAID_PLAN_SCREEN_BONUS} extra screen on top of the computed nominal
 * cap (screens only — CUSTOM storage stays purchased-derived), and any org
 * with a finite storage cap receives its earned referral storage perk
 * (`referralStorageBonusMb`) on top of the computed `maxStorage` — the two
 * bonuses touch different limits and stack without interacting.
 */
export function effectiveLimitsFor(org: LimitsOrgInput, rights?: SoftwareRightsService): OrganizationLimits {
  const legacy = legacyEffectiveLimitsFor(org);
  if (!rights?.hasPurchasedVersion()) return legacy;
  return { ...legacy, maxScreens: rights.effectiveScreenLimit(legacy.maxScreens), maxStorage: rights.effectiveStorageMb(legacy.maxStorage) };
}

function legacyEffectiveLimitsFor(org: LimitsOrgInput): OrganizationLimits {
  if (org.plan === OrgPlan.CUSTOM) {
    const screens = Math.max(0, Math.trunc(org.screenAddonQuantity ?? 0));
    return withReferralStorageBonus(
      org.referralStorageBonusMb,
      withPaidScreenBonus(org.plan, {
        ...defaultLimitsFor(OrgPlan.CUSTOM),
        maxScreens: screens,
        // 1 GB = 1000 MB here, matching the named-tier convention (5 GB = 5000).
        // Storage is computed from the raw PURCHASED units — the +1 bonus
        // screen applied afterwards grants zero extra GB.
        maxStorage: screens * CUSTOM_STORAGE_GB_PER_SCREEN * 1000,
      }),
    );
  }
  return withReferralStorageBonus(
    org.referralStorageBonusMb,
    withPaidScreenBonus(org.plan, defaultLimitsFor(org.plan)),
  );
}

/** Effective screen cap for an org (custom-aware). */
export function effectiveScreenLimit(org: LimitsOrgInput, rights?: SoftwareRightsService): number {
  return effectiveLimitsFor(org, rights).maxScreens;
}

// ── FREE-tier 1-month complimentary period ──────────────────────────────────

/** Length of the FREE plan's complimentary period before playback locks. */
export const FREE_PERIOD_MONTHS = 1;

/** Add N calendar months while preserving the UTC clock across DST changes. */
export function addMonths(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

/** Original complimentary deadline, retained across paid hosting transitions. */
export function resolveOriginalFreeExpiresAt(
  org: Pick<Organization, 'freeExpiresAt' | 'createdAt'>,
): Date {
  return org.freeExpiresAt ?? addMonths(org.createdAt, FREE_PERIOD_MONTHS);
}

/**
 * Resolve when a FREE org's complimentary period lapses. Uses the explicit
 * `freeExpiresAt` column when set; otherwise derives it lazily from the org's
 * creation date (createdAt + {@link FREE_PERIOD_MONTHS}) so rows predating the
 * column still enforce correctly. Returns null on any paid plan.
 */
export function resolveFreeExpiresAt(
  org: Pick<Organization, 'plan' | 'freeExpiresAt' | 'createdAt'>,
): Date | null {
  if (org.plan !== OrgPlan.FREE) return null;
  return resolveOriginalFreeExpiresAt(org);
}

/**
 * True when a FREE org's complimentary period has elapsed — playback is
 * locked (content preserved) until the org upgrades. Always false on a paid
 * plan, so upgrading instantly unlocks.
 */
export function isFreeExpired(
  org: Pick<Organization, 'plan' | 'freeExpiresAt' | 'createdAt'>,
  now: Date = new Date(),
): boolean {
  const expiresAt = resolveFreeExpiresAt(org);
  return expiresAt !== null && expiresAt.getTime() <= now.getTime();
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

@Injectable()
export class OrganizationsService {
  private readonly logger = new Logger(OrganizationsService.name);

  constructor(
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(Membership)
    private readonly membershipRepo: Repository<Membership>,
    // Perf 3.6 — org-wide config-ETag invalidation on settings changes. A
    // bare REDIS_CLIENT (RedisModule is @Global) + the exported key helper
    // rather than an OrganizationsModule → ScreensModule import: this module
    // sits under auth in the graph and must not pull the screens graph in
    // (same reasoning as the SESSION_REVOCATION Redis hop). `@Optional()` +
    // appended LAST so the positional constructor mocks in the unit tests
    // stay aligned; always bound in production.
    @Optional()
    @Inject(REDIS_CLIENT)
    private readonly redis?: Redis,
    // Auth-pair cache (SECURITY.md I-32). Same `@Optional()` + appended-LAST
    // reasoning as the Redis client above; always bound in production
    // (OrganizationsModule imports AuthPairModule).
    @Optional()
    private readonly authPairCache?: AuthPairCacheService,
  ) {}

  async findById(id: string): Promise<Organization> {
    const org = await this.orgRepo.findOne({ where: { id } });
    if (!org) {
      throw new NotFoundException(`Organization ${id} not found`);
    }
    return org;
  }

  async allocateSlug(preferred: string): Promise<string> {
    const base = slugify(preferred) || 'org';
    let candidate = base;
    let suffix = 1;
    while (await this.orgRepo.exists({ where: { slug: candidate } })) {
      suffix += 1;
      candidate = `${base}-${suffix}`;
      if (suffix > 1000) {
        throw new ConflictException('Could not allocate organization slug');
      }
    }
    return candidate;
  }

  async listForUser(userId: string): Promise<Array<{ organization: Organization; role: OrgRole }>> {
    const memberships = await this.membershipRepo.find({
      where: { userId, isActive: true },
      relations: { organization: true },
      order: { createdAt: 'ASC' },
    });
    return memberships.map((m) => ({ organization: m.organization, role: m.role }));
  }

  /**
   * Resolve the user's active membership in an org, or null.
   *
   * Pass `options.withOrganization` to hydrate `membership.organization` in
   * the SAME query (a join, not a second round-trip). TenantGuard uses this
   * so its per-request org checks (platform suspension on every method,
   * free-period expiry on mutations) cost no extra query.
   */
  async findMembership(
    userId: string,
    organizationId: string,
    options?: { withOrganization?: boolean },
  ): Promise<Membership | null> {
    return this.membershipRepo.findOne({
      where: { userId, organizationId, isActive: true },
      ...(options?.withOrganization ? { relations: { organization: true } } : {}),
    });
  }

  /**
   * Per-request membership resolution for `TenantGuard` — SECURITY.md I-32.
   *
   * Serves the (userId, orgId) pair from the auth-pair cache (30s hard TTL)
   * and falls open to {@link findMembership} `{ withOrganization: true }` on a
   * miss or any Redis fault. Only an ACTIVE membership is ever cached — a
   * null (absent/inactive) result always comes from the DB, so granting
   * access is never delayed. The cache-hit path reconstructs entity instances
   * carrying EXACTLY the fields the guard chain and `@CurrentMembership()`
   * consumers read (membership id/userId/organizationId/role/isActive; org
   * id/plan/suspendedAt/freeExpiresAt/createdAt) — nothing downstream of
   * TenantGuard may start reading additional membership/org fields off the
   * request without adding them to {@link AuthPairSnapshot}. ONLY the guard
   * path may use this method; every other caller needs the fresh row.
   */
  async findMembershipForAuth(
    userId: string,
    organizationId: string,
  ): Promise<Membership | null> {
    const cached = await this.authPairCache?.getPair(userId, organizationId);
    if (cached) {
      return this.membershipFromSnapshot(cached);
    }
    const membership = await this.findMembership(userId, organizationId, {
      withOrganization: true,
    });
    if (membership && membership.organization) {
      const org = membership.organization;
      this.authPairCache?.setPair(userId, organizationId, {
        membership: {
          id: membership.id,
          userId: membership.userId,
          organizationId: membership.organizationId,
          role: membership.role,
        },
        organization: {
          id: org.id,
          plan: org.plan,
          suspendedAt: org.suspendedAt ? org.suspendedAt.toISOString() : null,
          freeExpiresAt: org.freeExpiresAt ? org.freeExpiresAt.toISOString() : null,
          createdAt: org.createdAt.toISOString(),
        },
      });
    }
    return membership;
  }

  /** Rebuild the entity slice {@link findMembershipForAuth} hands the guard. */
  private membershipFromSnapshot(snapshot: AuthPairSnapshot): Membership {
    const org = new Organization();
    org.id = snapshot.organization.id;
    org.plan = snapshot.organization.plan;
    org.suspendedAt = snapshot.organization.suspendedAt
      ? new Date(snapshot.organization.suspendedAt)
      : null;
    org.freeExpiresAt = snapshot.organization.freeExpiresAt
      ? new Date(snapshot.organization.freeExpiresAt)
      : null;
    org.createdAt = new Date(snapshot.organization.createdAt);
    const membership = new Membership();
    membership.id = snapshot.membership.id;
    membership.userId = snapshot.membership.userId;
    membership.organizationId = snapshot.membership.organizationId;
    membership.role = snapshot.membership.role;
    membership.isActive = true; // only active memberships are ever cached
    membership.organization = org;
    return membership;
  }

  /**
   * Batch membership re-check for the DashboardGateway revocation sweep. Given
   * the DISTINCT (userId, organizationId) pairs of currently-connected sockets,
   * return the `${userId}:${organizationId}` keys of the pairs that are STILL an
   * active membership.
   *
   * One query fetches every active membership row across the connected users AND
   * orgs (`WHERE user_id IN (...) AND organization_id IN (...) AND is_active`),
   * then an in-memory pass keeps ONLY the exact pairs asked for — so a user who
   * is a member of a DIFFERENT queried org can never be credited for a pair that
   * was never active. Cost scales with distinct connected users, not with
   * sockets. Errors propagate so the sweep can fold a lookup failure into its
   * failure policy (a DB blip skips the tick, never mass-drops).
   */
  async findActiveMembershipKeys(
    pairs: { userId: string; orgId: string }[],
  ): Promise<Set<string>> {
    const result = new Set<string>();
    if (pairs.length === 0) {
      return result;
    }
    const requested = new Set(pairs.map((p) => `${p.userId}:${p.orgId}`));
    const userIds = Array.from(new Set(pairs.map((p) => p.userId)));
    const orgIds = Array.from(new Set(pairs.map((p) => p.orgId)));
    const rows = await this.membershipRepo.find({
      where: { userId: In(userIds), organizationId: In(orgIds), isActive: true },
      select: { userId: true, organizationId: true },
    });
    for (const row of rows) {
      const key = `${row.userId}:${row.organizationId}`;
      if (requested.has(key)) {
        result.add(key);
      }
    }
    return result;
  }

  /**
   * Apply a partial update to the active organization. Only the OWNER may
   * call this — the controller enforces RBAC via `@Roles(OrgRole.OWNER)`.
   *
   * `name` and `slug` are top-level columns. `timezone` and `locale` are
   * merged into the free-form `settings` jsonb so we don't need a schema
   * migration to add them. `businessProfile` is a dedicated nullable JSONB
   * column — when present in the patch it is merged field-by-field over the
   * existing profile (so a partial submit never clobbers untouched fields).
   * A `slug` change is tested for uniqueness against the DB unique index —
   * collisions raise ConflictException.
   */
  async updateMe(
    organizationId: string,
    patch: {
      name?: string;
      slug?: string;
      timezone?: string;
      locale?: string;
      businessProfile?: Partial<OrganizationBusinessProfile>;
      disableSelfServicePairing?: boolean;
      /**
       * Optional disconnect PIN (pairing-redesign P2.4). A 4..8 digit string
       * SETS the PIN (stored only as a bcrypt hash, cost 12 — see below). An
       * explicit `null` or empty string CLEARS it. `undefined` (key absent)
       * leaves the PIN unchanged. The plaintext is hashed here and never
       * logged/stored/returned.
       */
      disconnectPin?: string | null;
      /**
       * Org-level schedule-gap default content (ADR 181 follow-up). A playlist
       * UUID SETS the default; an explicit `null` CLEARS it. `undefined` (key
       * absent) leaves it unchanged. The playlist is validated org-scoped
       * before persisting (Rule 6).
       */
      defaultContentPlaylistId?: string | null;
    },
  ): Promise<Organization> {
    const org = await this.findById(organizationId);

    let changed = false;

    if (patch.name !== undefined && patch.name !== org.name) {
      org.name = patch.name;
      changed = true;
    }

    if (patch.slug !== undefined && patch.slug !== org.slug) {
      const collision = await this.orgRepo.exists({ where: { slug: patch.slug } });
      if (collision) {
        throw new ConflictException(`Organization slug "${patch.slug}" is already taken`);
      }
      org.slug = patch.slug;
      changed = true;
    }

    if (patch.timezone !== undefined || patch.locale !== undefined) {
      const nextSettings: Record<string, unknown> = { ...(org.settings ?? {}) };
      if (patch.timezone !== undefined && nextSettings.timezone !== patch.timezone) {
        nextSettings.timezone = patch.timezone;
        changed = true;
      }
      if (patch.locale !== undefined && nextSettings.locale !== patch.locale) {
        nextSettings.locale = patch.locale;
        changed = true;
      }
      org.settings = nextSettings;
    }

    if (patch.businessProfile !== undefined) {
      // Merge field-by-field over the existing profile (defaulting every field
      // to null) so a partial submit never wipes untouched fields, and the
      // stored shape is always the full OrganizationBusinessProfile.
      const current: OrganizationBusinessProfile = {
        billingEmail: null,
        vatId: null,
        legalName: null,
        industry: null,
        companySize: null,
        addressLine1: null,
        addressLine2: null,
        city: null,
        postalCode: null,
        country: null,
        ...(org.businessProfile ?? {}),
      };
      org.businessProfile = { ...current, ...patch.businessProfile };
      changed = true;
    }

    if (
      patch.disableSelfServicePairing !== undefined &&
      patch.disableSelfServicePairing !== org.disableSelfServicePairing
    ) {
      org.disableSelfServicePairing = patch.disableSelfServicePairing;
      changed = true;
    }

    if (patch.disconnectPin !== undefined) {
      // null / "" clears the PIN; a 4..8 digit string (already validated by the
      // DTO) sets it. We store ONLY a bcrypt hash — salted + slow, so the
      // low-entropy PIN can't be recovered from a leaked hash by offline brute
      // force (12 rounds, matching the auth password policy). The plaintext is
      // never persisted, logged, or returned. Log the transition by intent only.
      // (bcrypt re-salts every call, so we always re-hash on a set rather than
      // diffing the hash.)
      if (patch.disconnectPin === null || patch.disconnectPin === '') {
        if (org.disconnectPinHash !== null) {
          org.disconnectPinHash = null;
          changed = true;
          this.logger.log(`Organization ${org.id} disconnect PIN cleared`);
        }
      } else {
        org.disconnectPinHash = await bcrypt.hash(patch.disconnectPin, 12);
        changed = true;
        this.logger.log(`Organization ${org.id} disconnect PIN set`);
      }
    }

    if (patch.defaultContentPlaylistId !== undefined) {
      if (patch.defaultContentPlaylistId === null) {
        if (org.defaultContentPlaylistId !== null) {
          org.defaultContentPlaylistId = null;
          changed = true;
          this.logger.log(
            `Organization ${org.id} schedule-gap default content cleared`,
          );
        }
      } else {
        // Rule 6 — the FK carries no org component, so a bare-id lookup would
        // let one org point its default at another org's playlist. Scope the
        // existence check to THIS org before persisting. (Query the Playlist
        // entity through the shared EntityManager rather than importing the
        // playlists graph — this module must not pull the screens/playlists
        // graph in, same reasoning as the config-epoch Redis hop above.)
        const exists = await this.orgRepo.manager.findOne(Playlist, {
          where: {
            id: patch.defaultContentPlaylistId,
            organizationId,
          },
          select: { id: true },
        });
        if (!exists) {
          throw new NotFoundException(
            `Playlist ${patch.defaultContentPlaylistId} not found in this organization`,
          );
        }
        if (org.defaultContentPlaylistId !== patch.defaultContentPlaylistId) {
          org.defaultContentPlaylistId = patch.defaultContentPlaylistId;
          changed = true;
          this.logger.log(
            `Organization ${org.id} schedule-gap default content set to playlist ${patch.defaultContentPlaylistId}`,
          );
        }
      }
    }

    if (!changed) {
      return org;
    }

    const saved = await this.orgRepo.save(org);
    this.logger.log(
      `Organization ${saved.id} updated (name="${saved.name}", slug="${saved.slug}")`,
    );
    // Perf 3.6 — org fields ride every screen's player config (name,
    // disconnect-PIN presence) and the org timezone feeds schedule
    // resolution, so any committed change bumps the org config epoch: ONE
    // INCR invalidates the config-ETag fast path org-wide (no per-screen
    // push exists on this path). Fire-and-forget; the helper never throws.
    if (this.redis) void bumpOrgConfigEpoch(this.redis, saved.id, this.logger);
    return saved;
  }
}
