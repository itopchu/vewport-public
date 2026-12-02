import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateMediaAssets1714300000000 implements MigrationInterface {
  name = 'CreateMediaAssets1714300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "public"."media_asset_status_enum" AS ENUM (
        'processing', 'ready', 'failed'
      )
    `);

    await queryRunner.query(`
      CREATE TYPE "public"."media_asset_type_enum" AS ENUM (
        'image', 'video', 'font', 'audio', 'document'
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "media_assets" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "file_name" character varying(512) NOT NULL,
        "original_name" character varying(512) NOT NULL,
        "media_type" "public"."media_asset_type_enum" NOT NULL,
        "mime_type" character varying(128) NOT NULL,
        "file_size" bigint NOT NULL,
        "width" integer,
        "height" integer,
        "duration" double precision,
        "url" text NOT NULL,
        "thumbnail_url" text,
        "storage_key" text NOT NULL,
        "checksum_sha256" character varying(64) NOT NULL,
        "tags" text[] NOT NULL DEFAULT '{}'::text[],
        "status" "public"."media_asset_status_enum" NOT NULL DEFAULT 'processing',
        "uploaded_by_user_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_media_assets" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_media_assets_org_checksum" UNIQUE ("organization_id", "checksum_sha256"),
        CONSTRAINT "FK_media_assets_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_media_assets_uploaded_by"
          FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users" ("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_media_assets_org_created_at" ON "media_assets" ("organization_id", "created_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_media_assets_org_type" ON "media_assets" ("organization_id", "media_type")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_media_assets_org_status" ON "media_assets" ("organization_id", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_media_assets_tags" ON "media_assets" USING GIN ("tags")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."IDX_media_assets_tags"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_media_assets_org_status"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_media_assets_org_type"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_media_assets_org_created_at"`);
    await queryRunner.query(`DROP TABLE "media_assets"`);
    await queryRunner.query(`DROP TYPE "public"."media_asset_type_enum"`);
    await queryRunner.query(`DROP TYPE "public"."media_asset_status_enum"`);
  }
}
