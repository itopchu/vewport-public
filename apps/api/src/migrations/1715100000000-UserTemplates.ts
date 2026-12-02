import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 6.2 Track A — promote `design_templates` from a system-only
 * catalog into a hybrid store that also holds user-created (per-org)
 * templates.
 *
 * Columns added:
 *  - `organization_id` (uuid, nullable): NULL = system template (the
 *    existing seeded rows keep this NULL so they stay globally visible);
 *    non-NULL = user-authored template owned by that organization.
 *  - `created_by_user_id` (uuid, nullable): the user who saved the
 *    template via "File → Save as template…". NULL for system templates
 *    and for any user-owned template whose author has been removed.
 *
 * Foreign keys mirror the `api_keys` convention (Decision #88):
 *  - org FK cascades on delete so user templates vanish with the tenant.
 *  - user FK sets NULL so deleting a user leaves authored templates
 *    intact for the remaining org members.
 *
 * A partial index on `organization_id` accelerates "own-org" filtering
 * without bloating the btree with system rows.
 */
export class UserTemplates1715100000000 implements MigrationInterface {
  name = 'UserTemplates1715100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "design_templates" ADD COLUMN "organization_id" uuid NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "design_templates"
         ADD CONSTRAINT "FK_design_templates_org"
         FOREIGN KEY ("organization_id")
         REFERENCES "organizations"("id")
         ON DELETE CASCADE`,
    );

    await queryRunner.query(
      `ALTER TABLE "design_templates" ADD COLUMN "created_by_user_id" uuid NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "design_templates"
         ADD CONSTRAINT "FK_design_templates_user"
         FOREIGN KEY ("created_by_user_id")
         REFERENCES "users"("id")
         ON DELETE SET NULL`,
    );

    await queryRunner.query(
      `CREATE INDEX "IDX_design_templates_org"
         ON "design_templates" ("organization_id")
         WHERE "organization_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_design_templates_org"`,
    );
    await queryRunner.query(
      `ALTER TABLE "design_templates" DROP CONSTRAINT IF EXISTS "FK_design_templates_user"`,
    );
    await queryRunner.query(
      `ALTER TABLE "design_templates" DROP COLUMN IF EXISTS "created_by_user_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "design_templates" DROP CONSTRAINT IF EXISTS "FK_design_templates_org"`,
    );
    await queryRunner.query(
      `ALTER TABLE "design_templates" DROP COLUMN IF EXISTS "organization_id"`,
    );
  }
}
