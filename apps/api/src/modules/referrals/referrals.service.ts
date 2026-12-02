import { randomInt } from 'node:crypto';
import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { OrgPlan, ReferralStatus } from '@vewport/shared-types';
import type {
  ReferralReward,
  ReferralState,
  ReferralSummary,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import {
  addMonths,
  resolveFreeExpiresAt,
} from '../organizations/organizations.service';
import { Organization } from '../organizations/entities/organization.entity';
import { Referral } from './entities/referral.entity';

/**
 * Storage bonus granted to a PAID referrer/referred org when a referral
 * qualifies: 1 GB of extra storage, in MB (repo convention: 1 GB = 1000 MB,
 * matching PLAN_LIMITS / the CUSTOM storage math). Accumulated on the
 * dedicated `organizations.referral_storage_bonus_mb` column, which
 * `effectiveLimitsFor` adds to the plan's computed `maxStorage` — NEVER on
 * the `limits` jsonb snapshot, which no enforcement path reads back. FREE
 * orgs instead get their complimentary period extended (see `rewardMonths`);
 * a paid org's period is irrelevant, so it gets capacity instead.
 */
const STORAGE_REWARD_MB = 1000; // 1 GB

/**
 * Code alphabet: uppercase letters + digits with the visually ambiguous
 * glyphs removed (no 0/O, 1/I/L). 8 chars over this 32-symbol set ≈ 40 bits,
 * collision-checked against the partial-unique `organizations.referral_code`.
 */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const MAX_MINT_ATTEMPTS = 12;

/** How many `pending` referrals one sweep tick will examine. */
const SWEEP_BATCH = 200;

/** Outcome of one {@link ReferralsService.qualifyAndReward} sweep. */
export interface ReferralRewardSweepResult {
  examined: number;
  rewarded: number;
  voided: number;
  errors: ReadonlyArray<{ referralId: string; message: string }>;
}

/**
 * The give-get referral loop.
 *
 * Three responsibilities:
 *  1. {@link getState} — the dashboard read: lazily mint the org's own share
 *     code, build its share URL, and list the referrals it has made.
 *  2. {@link recordReferralAtSignup} — called from `AuthService.register`
 *     inside the signup transaction to write the `pending` referral row and
 *     stamp the referred org's `referredByOrgId`.
 *  3. {@link qualifyAndReward} — the idempotent reward sweep: a referral
 *     qualifies once its referred org reaches `activationMilestoneAt`; both
 *     sides then receive a non-monetary perk (free-period extension for FREE
 *     orgs, +1 GB storage for paid orgs), capped per referrer.
 *
 * Every org-scoped read is filtered by org id; a rewarded row is never
 * re-rewarded (status guards + a row-level lock make the sweep safe under
 * concurrent ticks).
 */
@Injectable()
export class ReferralsService {
  private readonly logger = new Logger(ReferralsService.name);
  private readonly marketingUrl: string;
  private readonly maxRewards: number;
  private readonly rewardMonths: number;

  constructor(
    @InjectRepository(Referral)
    private readonly referralRepo: Repository<Referral>,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    private readonly dataSource: DataSource,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {
    this.marketingUrl = this.config
      .get('MARKETING_URL', { infer: true })
      .replace(/\/$/, '');
    this.maxRewards = this.config.get('REFERRAL_MAX_REWARDS', { infer: true });
    this.rewardMonths = this.config.get('REFERRAL_REWARD_MONTHS', {
      infer: true,
    });
  }

  // ───────────────────────────── read (dashboard) ─────────────────────────

  /**
   * The referrals page payload for one org. Mints the org's `referralCode`
   * lazily on first view (collision-checked against the partial-unique index),
   * builds the absolute share URL, and lists every referral this org has made.
   */
  async getState(orgId: string): Promise<ReferralState> {
    const code = await this.ensureReferralCode(orgId);

    const referrals = await this.referralRepo.find({
      where: { referrerOrgId: orgId },
      order: { createdAt: 'DESC' },
    });

    const summaries: ReferralSummary[] = referrals.map((r) =>
      this.toSummary(r),
    );
    const rewardedCount = referrals.filter(
      (r) => r.status === ReferralStatus.REWARDED,
    ).length;

    return {
      code,
      shareUrl: this.buildShareUrl(code),
      referrals: summaries,
      rewardedCount,
      maxRewards: this.maxRewards,
    };
  }

  /** `${MARKETING_URL}/en?ref=<code>` — the link an advocate shares. */
  private buildShareUrl(code: string): string {
    return this.marketingUrl + '/en?ref=' + encodeURIComponent(code);
  }

  private toSummary(r: Referral): ReferralSummary {
    return {
      id: r.id,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      qualifiedAt: r.qualifiedAt ? r.qualifiedAt.toISOString() : null,
      rewardedAt: r.rewardedAt ? r.rewardedAt.toISOString() : null,
      reward: r.reward ?? null,
    };
  }

  /**
   * Return the org's share code, minting + persisting one on first call.
   *
   * The mint loop draws a fresh random code and relies on the partial-unique
   * `organizations.referral_code` index to reject a collision: a losing race
   * (or an astronomically unlikely duplicate draw) surfaces as a
   * QueryFailedError, which we catch and retry. After {@link MAX_MINT_ATTEMPTS}
   * exhausted attempts we re-read (another request may have won the race and
   * set it) before giving up.
   */
  private async ensureReferralCode(orgId: string): Promise<string> {
    const existing = await this.orgRepo.findOne({
      where: { id: orgId },
      select: { id: true, referralCode: true },
    });
    if (existing?.referralCode) {
      return existing.referralCode;
    }

    for (let attempt = 0; attempt < MAX_MINT_ATTEMPTS; attempt += 1) {
      const candidate = ReferralsService.generateCode();
      try {
        // Conditional update: only the first writer (referral_code still NULL)
        // wins; everyone else affects 0 rows and re-reads the winner's code.
        const result = await this.orgRepo
          .createQueryBuilder()
          .update(Organization)
          .set({ referralCode: candidate })
          .where('id = :orgId', { orgId })
          .andWhere('referral_code IS NULL')
          .execute();

        if ((result.affected ?? 0) > 0) {
          this.logger.log(
            'Minted referral code ' + candidate + ' for org ' + orgId,
          );
          return candidate;
        }

        // Lost the race — another request already set a code. Re-read it.
        const fresh = await this.orgRepo.findOne({
          where: { id: orgId },
          select: { id: true, referralCode: true },
        });
        if (fresh?.referralCode) {
          return fresh.referralCode;
        }
      } catch (error: unknown) {
        // A unique-violation means `candidate` is already used by ANOTHER org.
        // Loop to draw a new one; anything else is unexpected.
        if (
          error instanceof QueryFailedError &&
          /duplicate|unique/i.test(error.message)
        ) {
          continue;
        }
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to mint referral code for org ' + orgId + ': ' + err.message,
          err.stack,
        );
        throw new InternalServerErrorException(
          'Could not allocate a referral code',
        );
      }
    }

    this.logger.error(
      'Exhausted referral-code mint attempts for org ' + orgId,
    );
    throw new InternalServerErrorException(
      'Could not allocate a referral code',
    );
  }

  /** Draw a random {@link CODE_LENGTH}-char code over {@link CODE_ALPHABET}. */
  static generateCode(): string {
    let out = '';
    for (let i = 0; i < CODE_LENGTH; i += 1) {
      out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    }
    return out;
  }

  // ─────────────────────────── signup-time record ─────────────────────────

  /**
   * Record a referral at the referred org's signup, INSIDE the caller's
   * register transaction (`tx`). Resolves the presented code to its owning
   * org, rejects a self-referral (referrer === referred), inserts a `pending`
   * referral row, and stamps the referred org's `referredByOrgId`.
   *
   * Best-effort by contract: an unknown/blank code, a self-referral, or a
   * duplicate (the referred org already has a referral row — the UNIQUE index)
   * is logged and skipped WITHOUT throwing, so a referral edge-case can never
   * abort a legitimate signup. Returns the created row, or null when skipped.
   */
  async recordReferralAtSignup(
    tx: EntityManager,
    referrerCode: string,
    referredOrgId: string,
    referredUserId: string,
  ): Promise<Referral | null> {
    const code = referrerCode.trim();
    if (!code) {
      return null;
    }

    const orgRepo = tx.getRepository(Organization);
    const referralRepo = tx.getRepository(Referral);

    const referrer = await orgRepo.findOne({
      where: { referralCode: code },
      select: { id: true },
    });
    if (!referrer) {
      this.logger.warn(
        'Signup used unknown referral code "' + code + '" — ignored',
      );
      return null;
    }

    if (referrer.id === referredOrgId) {
      this.logger.warn(
        'Ignoring self-referral for org ' + referredOrgId + ' (code ' + code + ')',
      );
      return null;
    }

    try {
      const row = referralRepo.create({
        referrerOrgId: referrer.id,
        referredOrgId,
        referredUserId,
        code,
        status: ReferralStatus.PENDING,
      });
      const saved = await referralRepo.save(row);

      await orgRepo.update(
        { id: referredOrgId },
        { referredByOrgId: referrer.id },
      );

      this.logger.log(
        'Recorded referral ' +
          saved.id +
          ': org ' +
          referrer.id +
          ' → org ' +
          referredOrgId,
      );
      return saved;
    } catch (error: unknown) {
      // UNIQUE(referred_org_id): the org was already referred. Skip silently —
      // the first referral wins and the duplicate is a no-op, never a failure.
      if (
        error instanceof QueryFailedError &&
        /duplicate|unique/i.test(error.message)
      ) {
        this.logger.warn(
          'Org ' + referredOrgId + ' already has a referral row — skipping',
        );
        return null;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to record referral for org ' + referredOrgId + ': ' + err.message,
        err.stack,
      );
      // Re-throw: a non-uniqueness failure here means the signup tx is in an
      // unknown state; surfacing it lets the transaction roll back cleanly.
      throw err;
    }
  }

  // ───────────────────────────── reward sweep ─────────────────────────────

  /**
   * One idempotent reward pass. Finds up to {@link SWEEP_BATCH} `pending`
   * referrals whose referred org has reached `activationMilestoneAt`, and for
   * each — under a row-level lock — grants both sides a perk if the referrer
   * is still under the program cap, otherwise voids it.
   *
   * Idempotent + concurrency-safe: each referral is processed in its own
   * transaction that re-reads the row `FOR UPDATE` and re-checks `status =
   * pending`, so two overlapping ticks never double-reward. Per-row failures
   * are isolated and reported; one bad row never aborts the batch.
   */
  async qualifyAndReward(now: Date = new Date()): Promise<ReferralRewardSweepResult> {
    const candidates = await this.referralRepo
      .createQueryBuilder('r')
      .innerJoin(
        Organization,
        'ref',
        'ref.id = r.referred_org_id',
      )
      .where('r.status = :pending', { pending: ReferralStatus.PENDING })
      .andWhere('ref.activation_milestone_at IS NOT NULL')
      // PROPERTY path, not the column name: `.take()` + a join puts TypeORM on
      // its distinct-ids pagination path, which resolves the orderBy through
      // entity metadata — a raw column name ('r.created_at') finds no property
      // and throws `Cannot read properties of undefined (reading
      // 'databaseName')` while BUILDING the query, on every sweep tick.
      .orderBy('r.createdAt', 'ASC')
      .take(SWEEP_BATCH)
      .getMany();

    let rewarded = 0;
    let voided = 0;
    const errors: Array<{ referralId: string; message: string }> = [];

    for (const candidate of candidates) {
      try {
        const outcome = await this.rewardOne(candidate.id, now);
        if (outcome === 'rewarded') rewarded += 1;
        else if (outcome === 'voided') voided += 1;
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.error(
          'Reward sweep: referral ' + candidate.id + ' failed: ' + msg,
        );
        errors.push({ referralId: candidate.id, message: msg });
      }
    }

    return {
      examined: candidates.length,
      rewarded,
      voided,
      errors,
    };
  }

  /**
   * Process a single referral in its own transaction. Re-reads the referral
   * `FOR UPDATE` and bails unless it is still `pending` with an activated
   * referred org (the guard that makes the sweep idempotent). Grants both
   * sides a perk when the referrer is under the cap; otherwise voids the row.
   */
  private async rewardOne(
    referralId: string,
    now: Date,
  ): Promise<'rewarded' | 'voided' | 'skipped'> {
    return this.dataSource.transaction(async (tx) => {
      const referralRepo = tx.getRepository(Referral);
      const orgRepo = tx.getRepository(Organization);

      const referral = await referralRepo
        .createQueryBuilder('r')
        .setLock('pessimistic_write')
        .where('r.id = :id', { id: referralId })
        .getOne();

      // Idempotency guard: another tick may have already advanced it.
      if (!referral || referral.status !== ReferralStatus.PENDING) {
        return 'skipped';
      }

      const referred = await orgRepo.findOne({
        where: { id: referral.referredOrgId },
      });
      if (!referred || referred.activationMilestoneAt === null) {
        // Not actually activated (shouldn't happen — the batch query filtered
        // on it — but stay defensive). Leave it pending for a later tick.
        return 'skipped';
      }

      // Cap check: count this referrer's already-rewarded referrals.
      const rewardedSoFar = await referralRepo.count({
        where: {
          referrerOrgId: referral.referrerOrgId,
          status: ReferralStatus.REWARDED,
        },
      });
      if (rewardedSoFar >= this.maxRewards) {
        referral.status = ReferralStatus.VOID;
        referral.qualifiedAt = now;
        await referralRepo.save(referral);
        this.logger.warn(
          'Referral ' +
            referral.id +
            ' voided: referrer ' +
            referral.referrerOrgId +
            ' at reward cap (' +
            this.maxRewards +
            ')',
        );
        return 'voided';
      }

      const referrer = await orgRepo.findOne({
        where: { id: referral.referrerOrgId },
      });
      if (!referrer) {
        // Referrer org vanished (deleted). Void rather than crash the sweep.
        referral.status = ReferralStatus.VOID;
        referral.qualifiedAt = now;
        await referralRepo.save(referral);
        this.logger.warn(
          'Referral ' +
            referral.id +
            ' voided: referrer org ' +
            referral.referrerOrgId +
            ' no longer exists',
        );
        return 'voided';
      }

      // Grant BOTH sides their (plan-appropriate) perk.
      const referrerReward = this.grantReward(referrer, now);
      const referredReward = this.grantReward(referred, now);
      await orgRepo.save(referrer);
      await orgRepo.save(referred);

      referral.status = ReferralStatus.REWARDED;
      referral.qualifiedAt = now;
      referral.rewardedAt = now;
      // The referred org's perk is what the referring org "sees" as the reward
      // on its summary; both sides receive an equivalent perk for their plan.
      referral.reward = referrerReward;
      await referralRepo.save(referral);

      this.logger.log(
        'Referral ' +
          referral.id +
          ' rewarded — referrer ' +
          referral.referrerOrgId +
          ' (' +
          this.describeReward(referrerReward) +
          '), referred ' +
          referral.referredOrgId +
          ' (' +
          this.describeReward(referredReward) +
          ')',
      );
      return 'rewarded';
    });
  }

  /**
   * Apply the plan-appropriate perk to `org` IN PLACE and return the
   * {@link ReferralReward} describing it. FREE orgs get their complimentary
   * period extended by {@link rewardMonths} (measured from the later of now or
   * the current expiry, so stacking never shortens it); paid orgs accumulate
   * +{@link STORAGE_REWARD_MB} MB on `referralStorageBonusMb` — the dedicated
   * column `effectiveLimitsFor` layers onto every storage gate. The `limits`
   * jsonb snapshot is deliberately NOT touched: it is enforcement-dead (every
   * gate recomputes from plan + quantities) and MB-denominated, so writing it
   * would both do nothing and corrupt the stored shape. The caller persists
   * `org`.
   */
  private grantReward(org: Organization, now: Date): ReferralReward {
    if (org.plan === OrgPlan.FREE) {
      const currentExpiry = resolveFreeExpiresAt(org) ?? now;
      const base =
        currentExpiry.getTime() > now.getTime() ? currentExpiry : now;
      org.freeExpiresAt = addMonths(base, this.rewardMonths);
      return { kind: 'free_period_months', amount: this.rewardMonths };
    }

    org.referralStorageBonusMb =
      (org.referralStorageBonusMb ?? 0) + STORAGE_REWARD_MB;
    return { kind: 'storage_mb', amount: STORAGE_REWARD_MB };
  }

  private describeReward(reward: ReferralReward): string {
    return reward.kind === 'free_period_months'
      ? '+' + reward.amount + 'mo free'
      : '+' + reward.amount + ' MB storage';
  }

  /**
   * Count of `pending` referrals across all orgs whose referred org is already
   * activated — i.e. the work waiting for the next sweep. Not called by the
   * scheduler (its boot-time backlog log was dropped when the first sweep
   * gained a start-up delay); kept as an ops/diagnostics helper for gauging
   * the sweep backlog.
   */
  async countDueReferrals(): Promise<number> {
    return this.referralRepo
      .createQueryBuilder('r')
      .innerJoin(Organization, 'ref', 'ref.id = r.referred_org_id')
      .where('r.status = :pending', { pending: ReferralStatus.PENDING })
      .andWhere('ref.activation_milestone_at IS NOT NULL')
      .getCount();
  }
}
