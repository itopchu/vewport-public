import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds an optional per-schedule IANA timezone override
 * (`schedules.timezone`).
 *
 * Recurring day-parting / weekly / monthly windows describe a tenant's
 * wall-clock office hours. Before this column they were evaluated against the
 * API server clock (UTC in production), so non-UTC tenants' windows fired at
 * the wrong local time. The resolver now evaluates recurring windows in the
 * tenant's timezone: a per-schedule `timezone` (this column) wins, otherwise
 * the org timezone (`organizations.settings.timezone` JSONB) is used, falling
 * back to `'UTC'`. Absolute `starts_at`/`ends_at` instants stay UTC and are
 * unaffected.
 *
 * Pure additive: a nullable `varchar(64)` column, so every existing schedule
 * keeps `timezone = NULL` (inherit org timezone → UTC) and nothing changes
 * behaviourally for UTC tenants. Reversible (down drops the column).
 * Idempotent guards (IF NOT EXISTS / IF EXISTS) mirror the other additive
 * migrations so a partial re-run is safe.
 */
export class AddScheduleTimezone1719200000000 implements MigrationInterface {
  name = 'AddScheduleTimezone1719200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "schedules" ADD COLUMN IF NOT EXISTS "timezone" varchar(64)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "schedules" DROP COLUMN IF EXISTS "timezone"`,
    );
  }
}
