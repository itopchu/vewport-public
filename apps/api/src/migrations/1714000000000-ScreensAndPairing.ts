import { MigrationInterface, QueryRunner } from 'typeorm';

export class ScreensAndPairing1714000000000 implements MigrationInterface {
  name = 'ScreensAndPairing1714000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "public"."screen_status_enum" AS ENUM (
        'online', 'offline', 'error', 'pairing'
      )
    `);

    await queryRunner.query(`
      CREATE TYPE "public"."screen_orientation_enum" AS ENUM (
        'landscape', 'portrait'
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "screen_groups" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "name" character varying(120) NOT NULL,
        "description" text,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_screen_groups" PRIMARY KEY ("id"),
        CONSTRAINT "FK_screen_groups_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_screen_groups_organization_id" ON "screen_groups" ("organization_id")`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_screen_groups_org_name_lower"
      ON "screen_groups" ("organization_id", (lower("name")))
    `);

    await queryRunner.query(`
      CREATE TABLE "screens" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "name" character varying(120) NOT NULL,
        "orientation" "public"."screen_orientation_enum" NOT NULL DEFAULT 'landscape',
        "resolution_w" integer NOT NULL DEFAULT 1920,
        "resolution_h" integer NOT NULL DEFAULT 1080,
        "status" "public"."screen_status_enum" NOT NULL DEFAULT 'pairing',
        "token_hash" character varying(128),
        "last_seen_at" TIMESTAMP WITH TIME ZONE,
        "last_ip" character varying(64),
        "user_agent" text,
        "current_group_id" uuid,
        "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_screens" PRIMARY KEY ("id"),
        CONSTRAINT "FK_screens_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_screens_current_group"
          FOREIGN KEY ("current_group_id") REFERENCES "screen_groups" ("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_screens_org_created_at" ON "screens" ("organization_id", "created_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_screens_org_status" ON "screens" ("organization_id", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_screens_current_group_id" ON "screens" ("current_group_id")`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_screens_token_hash"
      ON "screens" ("token_hash")
      WHERE "token_hash" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE "screen_group_members" (
        "group_id" uuid NOT NULL,
        "screen_id" uuid NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_screen_group_members" PRIMARY KEY ("group_id", "screen_id"),
        CONSTRAINT "FK_screen_group_members_group"
          FOREIGN KEY ("group_id") REFERENCES "screen_groups" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_screen_group_members_screen"
          FOREIGN KEY ("screen_id") REFERENCES "screens" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_screen_group_members_screen_id" ON "screen_group_members" ("screen_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "screen_group_members"`);
    await queryRunner.query(`DROP INDEX "public"."UQ_screens_token_hash"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_screens_current_group_id"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_screens_org_status"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_screens_org_created_at"`);
    await queryRunner.query(`DROP TABLE "screens"`);
    await queryRunner.query(`DROP INDEX "public"."UQ_screen_groups_org_name_lower"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_screen_groups_organization_id"`);
    await queryRunner.query(`DROP TABLE "screen_groups"`);
    await queryRunner.query(`DROP TYPE "public"."screen_orientation_enum"`);
    await queryRunner.query(`DROP TYPE "public"."screen_status_enum"`);
  }
}
