import { MigrationInterface, QueryRunner } from 'typeorm';

export class DesignsAndVersions1714100000000 implements MigrationInterface {
  name = 'DesignsAndVersions1714100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "public"."design_status_enum" AS ENUM (
        'draft', 'published', 'archived'
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "designs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "name" character varying(255) NOT NULL,
        "description" text,
        "tags" text[] NOT NULL DEFAULT '{}'::text[],
        "width" integer NOT NULL,
        "height" integer NOT NULL,
        "default_duration" integer NOT NULL DEFAULT 10,
        "status" "public"."design_status_enum" NOT NULL DEFAULT 'draft',
        "thumbnail_url" text,
        "current_version" integer NOT NULL DEFAULT 1,
        "canvas_data" jsonb,
        "animation_data" jsonb,
        "created_by_id" uuid,
        "last_edited_by_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_designs" PRIMARY KEY ("id"),
        CONSTRAINT "FK_designs_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_designs_created_by"
          FOREIGN KEY ("created_by_id") REFERENCES "users" ("id") ON DELETE SET NULL,
        CONSTRAINT "FK_designs_last_edited_by"
          FOREIGN KEY ("last_edited_by_id") REFERENCES "users" ("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_designs_org_created_at" ON "designs" ("organization_id", "created_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_designs_org_status" ON "designs" ("organization_id", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_designs_org_updated_at" ON "designs" ("organization_id", "updated_at" DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE "design_versions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "design_id" uuid NOT NULL,
        "version_number" integer NOT NULL,
        "canvas_data" jsonb NOT NULL,
        "animation_data" jsonb,
        "change_note" text,
        "created_by_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_design_versions" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_design_versions_design_version"
          UNIQUE ("design_id", "version_number"),
        CONSTRAINT "FK_design_versions_design"
          FOREIGN KEY ("design_id") REFERENCES "designs" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_design_versions_created_by"
          FOREIGN KEY ("created_by_id") REFERENCES "users" ("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_design_versions_design_version" ON "design_versions" ("design_id", "version_number" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."IDX_design_versions_design_version"`);
    await queryRunner.query(`DROP TABLE "design_versions"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_designs_org_updated_at"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_designs_org_status"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_designs_org_created_at"`);
    await queryRunner.query(`DROP TABLE "designs"`);
    await queryRunner.query(`DROP TYPE "public"."design_status_enum"`);
  }
}
