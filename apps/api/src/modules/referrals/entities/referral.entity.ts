import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ReferralStatus } from '@vewport/shared-types';
import type { ReferralReward } from '@vewport/shared-types';

/**
 * A single referral (`referrals` table, migration 1719800000000).
 *
 * One row per referred org — the partial-unique `UQ_referrals_referred_org`
 * index enforces that an org can be referred at most once (the anti-abuse
 * guarantee). The row is written at the referred org's signup with
 * `status = 'pending'`; the daily reward sweep flips it to `'rewarded'`
 * (stamping `qualifiedAt` + `rewardedAt` and persisting the granted
 * {@link ReferralReward} on both sides) once the referred org reaches its
 * activation milestone, or to `'void'` when it is disqualified (self-referral
 * or the referrer is over the program cap).
 *
 * Column names mirror the migration exactly (snake_case); `status` is a plain
 * varchar typed to {@link ReferralStatus} rather than a PG enum so a new state
 * never needs an `ALTER TYPE` — the closed set is enforced in the app layer.
 */
@Entity('referrals')
@Index('IDX_referrals_referrer', ['referrerOrgId'])
@Index('IDX_referrals_code', ['code'])
// Partial index serving the hourly reward sweep (PERFORMANCE_PLAN Phase 3.5):
// it only ever scans `status = 'pending'`, while rewarded/void rows accumulate
// forever — so the index stays small no matter how the table grows. `status`
// is a plain varchar (see the entity comment), hence the string-literal
// predicate rather than an enum cast.
@Index('IDX_referrals_status_pending', ['status'], {
  where: "status = 'pending'",
})
export class Referral {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** The org that owns the share code this signup used. */
  @Column({ name: 'referrer_org_id', type: 'uuid' })
  referrerOrgId!: string;

  /** The org created by the referred signup. Unique across all referrals. */
  @Column({ name: 'referred_org_id', type: 'uuid' })
  referredOrgId!: string;

  /** The user who signed up via the referral (the referred org's owner). */
  @Column({ name: 'referred_user_id', type: 'uuid', nullable: true })
  referredUserId!: string | null;

  /** The share code presented at signup — denormalised for audit/debugging. */
  @Column({ type: 'varchar', length: 16 })
  code!: string;

  /**
   * Lifecycle state. Defaults to `pending`; only the reward sweep advances it.
   * Typed to {@link ReferralStatus} but stored as a 16-char varchar.
   */
  @Column({ type: 'varchar', length: 16, default: ReferralStatus.PENDING })
  status!: ReferralStatus;

  /** When the referred org reached activation (set alongside the reward). */
  @Column({ name: 'qualified_at', type: 'timestamptz', nullable: true })
  qualifiedAt!: Date | null;

  /** When the reward was granted to both sides (set alongside `status='rewarded'`). */
  @Column({ name: 'rewarded_at', type: 'timestamptz', nullable: true })
  rewardedAt!: Date | null;

  /** The perk granted to each side, or NULL until the reward sweep runs. */
  @Column({ type: 'jsonb', nullable: true })
  reward!: ReferralReward | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
