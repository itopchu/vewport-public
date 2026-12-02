import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Launch-audit security finding — screen participation token has no expiry,
 * no rotation, and no replay protection. Adds a `token_issued_at` column to
 * the `screens` table so the gateway can enforce a max-age policy
 * (`MAX_TOKEN_AGE_DAYS`, default 90) and reject stale tokens with a
 * policy-violation close.
 *
 * Backfill choice — chosen over the "only enforce on tokens issued AFTER
 * this ships" alternative because:
 *   1. The policy is the same for new and old tokens; differentiating
 *      adds branchy logic to the auth path that's easy to get wrong.
 *   2. Pre-existing paired screens get a fresh clock starting at deploy
 *      time, so they're not invalidated mid-flight — they simply have
 *      90 days from now to be re-paired in the natural rotation cadence.
 *   3. The alternative (NULL == "exempt") is a permanent footgun: any
 *      future code that forgets the null-check re-introduces the bug.
 *      Backfilling means the NULL-tokenIssuedAt branch only ever fires
 *      for unpaired screens, where it's already a no-op (no token ⇒
 *      auth fails on missing tokenHash before we read the column).
 *
 * Pure additive — no existing column types change, no rows are deleted.
 */
export class AddScreenTokenIssuedAt1715840000000 implements MigrationInterface {
  name = 'AddScreenTokenIssuedAt1715840000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Add the column nullable so the ALTER doesn't rewrite the table.
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN "token_issued_at" TIMESTAMP WITH TIME ZONE`,
    );

    // 2. Backfill currently-paired screens to NOW() so they get a fresh
    //    90-day clock instead of being invalidated at deploy time.
    //    Unpaired rows (token_hash IS NULL) stay NULL — they have no
    //    token whose age could be checked anyway.
    await queryRunner.query(
      `UPDATE "screens" SET "token_issued_at" = now() WHERE "token_hash" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "screens" DROP COLUMN "token_issued_at"`);
  }
}
