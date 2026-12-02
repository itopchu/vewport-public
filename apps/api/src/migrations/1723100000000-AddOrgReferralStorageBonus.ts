import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Referral give-get storage perk — the REAL mechanism.
 *
 * Adds one additive column to `organizations`:
 *
 *  - `referral_storage_bonus_mb` (integer) NOT NULL DEFAULT 0. Extra storage
 *    earned through the referral program, in MB (repo convention: 1 GB =
 *    1000 MB, matching the PLAN_LIMITS / CUSTOM storage math). Incremented by
 *    the referral reward sweep for PAID orgs (+1000 per qualified referral);
 *    read by `effectiveLimitsFor`, which adds it to the plan's computed
 *    `maxStorage` on every finite plan. Replaces the old dead-end write to the
 *    `limits` jsonb snapshot, which no enforcement path ever read back.
 *
 * Every existing row reads as 0, so the rollout changes nothing until the
 * sweep grants a reward. Pure additive + reversible. No index — the column is
 * never queried by, only read on the row.
 */
export class AddOrgReferralStorageBonus1723100000000
  implements MigrationInterface
{
  name = 'AddOrgReferralStorageBonus1723100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "referral_storage_bonus_mb" integer NOT NULL DEFAULT 0`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "referral_storage_bonus_mb"`,
    );
  }
}
