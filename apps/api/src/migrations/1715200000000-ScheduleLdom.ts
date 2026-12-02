import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 6.2 Track B: Last-Day-Of-Month (LDOM) support for MONTHLY schedules.
 *
 * Changes:
 *   1. Adds `monthly_last_day_of_month boolean NOT NULL DEFAULT false`.
 *   2. Widens the monthly_day_of_month CHECK from 1..28 to 1..31 so DTSTART-driven
 *      iCal imports with BYMONTHDAY=29|30|31 don't get rejected at the DB layer.
 *   3. Adds two cross-column CHECKs: LDOM only on MONTHLY, and monthly_day_of_month
 *      is mutually exclusive with monthly_last_day_of_month.
 */
export class ScheduleLdom1715200000000 implements MigrationInterface {
  name = 'ScheduleLdom1715200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "schedules" ADD COLUMN "monthly_last_day_of_month" boolean NOT NULL DEFAULT false`,
    );

    // Drop the legacy 1..28 check installed by CreateSchedules1714500000000.
    await queryRunner.query(
      `ALTER TABLE "schedules" DROP CONSTRAINT "CHK_schedules_monthly_day"`,
    );

    // Re-add with the wider 1..31 range; app-layer logic and the resolver's
    // LDOM helper handle short-month edge cases at runtime.
    await queryRunner.query(
      `ALTER TABLE "schedules" ADD CONSTRAINT "CHK_schedules_monthly_day_range"
         CHECK ("monthly_day_of_month" IS NULL OR ("monthly_day_of_month" BETWEEN 1 AND 31))`,
    );

    await queryRunner.query(
      `ALTER TABLE "schedules" ADD CONSTRAINT "CHK_schedules_ldom_only_monthly"
         CHECK ("monthly_last_day_of_month" = false OR "recurrence" = 'monthly')`,
    );

    await queryRunner.query(
      `ALTER TABLE "schedules" ADD CONSTRAINT "CHK_schedules_monthly_day_ldom_mutex"
         CHECK (NOT ("monthly_last_day_of_month" = true AND "monthly_day_of_month" IS NOT NULL))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "schedules" DROP CONSTRAINT "CHK_schedules_monthly_day_ldom_mutex"`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules" DROP CONSTRAINT "CHK_schedules_ldom_only_monthly"`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules" DROP CONSTRAINT "CHK_schedules_monthly_day_range"`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules" DROP COLUMN "monthly_last_day_of_month"`,
    );
    // Restore the original 1..28 check.
    await queryRunner.query(
      `ALTER TABLE "schedules" ADD CONSTRAINT "CHK_schedules_monthly_day"
         CHECK ("monthly_day_of_month" IS NULL OR ("monthly_day_of_month" BETWEEN 1 AND 28))`,
    );
  }
}
