import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Creates the `design_templates` table used by the Phase 5 template gallery.
 *
 * Notes:
 *  - System templates are GLOBAL: no `organization_id` FK. Seed via
 *    `apps/api/scripts/seed-templates.mjs` (Decision #82).
 *  - `category` stored as varchar(32) with a CHECK constraint (Decision #81:
 *    no Postgres ENUMs �?" keeps migrations reversible without ALTER TYPE).
 *  - Partial index on system rows accelerates the default gallery browse.
 */
export class CreateTemplates1714600000000 implements MigrationInterface {
  name = 'CreateTemplates1714600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "design_templates" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "name" character varying(255) NOT NULL,
        "description" text,
        "category" character varying(32) NOT NULL,
        "thumbnail_url" text,
        "canvas_data" jsonb NOT NULL,
        "width" int NOT NULL,
        "height" int NOT NULL,
        "is_system" boolean NOT NULL DEFAULT false,
        "usage_count" int NOT NULL DEFAULT 0,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_design_templates" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_design_templates_category"
          CHECK ("category" IN (
            'RETAIL','OFFICE','HEALTHCARE','HOSPITALITY',
            'EDUCATION','EVENTS','ANNOUNCEMENTS'
          )),
        CONSTRAINT "CHK_design_templates_width"
          CHECK ("width" BETWEEN 320 AND 7680),
        CONSTRAINT "CHK_design_templates_height"
          CHECK ("height" BETWEEN 240 AND 4320),
        CONSTRAINT "CHK_design_templates_usage_count"
          CHECK ("usage_count" >= 0)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_templates_category" ON "design_templates" ("category")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_templates_system" ON "design_templates" ("category") WHERE "is_system" = true`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_templates_system"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_templates_category"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "design_templates"`);
  }
}
