import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Widen the `schedules.content_type` CHECK constraint to match the current
 * `ScheduleContentType` enum.
 *
 * The original constraint (1714500000000) only allowed `('design','playlist')`.
 * `'design'` was migrated away + dropped from the enum in Phase 7
 * (1718100000000 repointed every design schedule at a playlist), and
 * `'livestream'` + `'sleep'` were added to the enum WITHOUT ever widening this
 * CHECK — so creating a livestream OR a sleep schedule currently fails at the
 * DB layer. This recreates the constraint as `('playlist','livestream','sleep')`,
 * fixing both. Safe because no `'design'` rows remain post-Phase-7 backfill.
 *
 * Idempotent (DROP IF EXISTS) + reversible (down restores the original pair).
 */
export class ScheduleContentTypeAllowSleep1718700000000
  implements MigrationInterface
{
  name = 'ScheduleContentTypeAllowSleep1718700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "schedules" DROP CONSTRAINT IF EXISTS "CHK_schedules_content_type"`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules"
         ADD CONSTRAINT "CHK_schedules_content_type"
         CHECK ("content_type" IN ('playlist','livestream','sleep'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Restore the original (pre-Phase-7) allowed set. Best-effort: if any
    // livestream/sleep rows exist this re-add would fail — but a rollback to a
    // pre-Phase-7 schema implies those rows have been migrated away first.
    await queryRunner.query(
      `ALTER TABLE "schedules" DROP CONSTRAINT IF EXISTS "CHK_schedules_content_type"`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules"
         ADD CONSTRAINT "CHK_schedules_content_type"
         CHECK ("content_type" IN ('design','playlist'))`,
    );
  }
}
