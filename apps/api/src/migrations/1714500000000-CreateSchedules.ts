import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateSchedules1714500000000 implements MigrationInterface {
  name = 'CreateSchedules1714500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "schedules" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "name" character varying(255) NOT NULL,
        "target_type" character varying(20) NOT NULL,
        "target_id" uuid NOT NULL,
        "content_type" character varying(20) NOT NULL,
        "content_id" uuid NOT NULL,
        "recurrence" character varying(20) NOT NULL,
        "starts_at" TIMESTAMP WITH TIME ZONE,
        "ends_at" TIMESTAMP WITH TIME ZONE,
        "start_time_of_day" time,
        "end_time_of_day" time,
        "days_of_week" int[] NOT NULL DEFAULT '{}'::int[],
        "monthly_day_of_month" int,
        "priority" int NOT NULL DEFAULT 50,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "created_by_user_id" uuid,
        CONSTRAINT "PK_schedules" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_schedules_target_type"
          CHECK ("target_type" IN ('screen','screen_group')),
        CONSTRAINT "CHK_schedules_content_type"
          CHECK ("content_type" IN ('design','playlist')),
        CONSTRAINT "CHK_schedules_recurrence"
          CHECK ("recurrence" IN ('once','daily','weekly','monthly','always')),
        CONSTRAINT "CHK_schedules_monthly_day"
          CHECK ("monthly_day_of_month" IS NULL OR ("monthly_day_of_month" BETWEEN 1 AND 28)),
        CONSTRAINT "CHK_schedules_priority"
          CHECK ("priority" BETWEEN 0 AND 100),
        CONSTRAINT "FK_schedules_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_schedules_created_by"
          FOREIGN KEY ("created_by_user_id") REFERENCES "users" ("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_schedules_org_target" ON "schedules" ("organization_id", "target_type", "target_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_schedules_org_updated_at" ON "schedules" ("organization_id", "updated_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_schedules_active_window" ON "schedules" ("starts_at", "ends_at") WHERE "starts_at" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_schedules_content" ON "schedules" ("content_type", "content_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_schedules_content"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_schedules_active_window"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_schedules_org_updated_at"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_schedules_org_target"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "schedules"`);
  }
}
