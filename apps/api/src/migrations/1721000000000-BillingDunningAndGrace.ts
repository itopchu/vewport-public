import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Billing dunning + grace windows (Workstream D).
 *
 * Three additive, nullable/default columns on `organizations`:
 *
 *  - `past_due_since`               — stamped when Stripe first reports a
 *    failed/past-due payment for the org's subscription. While set, the org
 *    KEEPS its paid plan/limits for the configured dunning grace window
 *    (BILLING_DUNNING_GRACE_DAYS, default 14) instead of the old instant
 *    drop to FREE. Cleared when the invoice is paid, the subscription goes
 *    back to active/trialing, or the grace-window downgrade runs.
 *  - `dunning_stage`                — how far through the dunning email
 *    sequence the org is (0 = none, 1 = payment-failed notice, 2 = day-7
 *    reminder, 3 = final warning). Reset to 0 with `past_due_since`.
 *  - `screen_quota_exceeded_since`  — stamped when the org's non-sample
 *    screen count first exceeds its effective plan limit (e.g. after a
 *    downgrade). After SCREEN_QUOTA_GRACE_DAYS the sweep disables the
 *    newest excess screens. Cleared once the org is back under its limit.
 *
 * Pure additive — every existing row reads as "not in dunning, not over
 * quota", so the rollout changes nothing until a webhook/sweep stamps it.
 */
export class BillingDunningAndGrace1721000000000 implements MigrationInterface {
  name = 'BillingDunningAndGrace1721000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "past_due_since" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "dunning_stage" smallint NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "screen_quota_exceeded_since" timestamptz NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "screen_quota_exceeded_since"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "dunning_stage"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "past_due_since"`,
    );
  }
}
