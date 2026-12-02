import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreatePlaylists1714400000000 implements MigrationInterface {
  name = 'CreatePlaylists1714400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "playlists" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "name" character varying(255) NOT NULL,
        "description" text,
        "defaults" jsonb NOT NULL DEFAULT
          '{"itemDurationSeconds":10,"transition":{"type":"fade","durationMs":400}}'::jsonb,
        "item_count" integer NOT NULL DEFAULT 0,
        "total_duration_seconds" integer NOT NULL DEFAULT 0,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_playlists" PRIMARY KEY ("id"),
        CONSTRAINT "FK_playlists_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_playlists_org_updated_at" ON "playlists" ("organization_id", "updated_at" DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE "playlist_items" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "playlist_id" uuid NOT NULL,
        "design_id" uuid NOT NULL,
        "position" integer NOT NULL,
        "duration_seconds_override" integer,
        "transition_override" jsonb,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_playlist_items" PRIMARY KEY ("id"),
        CONSTRAINT "FK_playlist_items_playlist"
          FOREIGN KEY ("playlist_id") REFERENCES "playlists" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_playlist_items_design"
          FOREIGN KEY ("design_id") REFERENCES "designs" ("id") ON DELETE RESTRICT,
        CONSTRAINT "UQ_playlist_items_playlist_position"
          UNIQUE ("playlist_id", "position")
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_playlist_items_playlist_position" ON "playlist_items" ("playlist_id", "position")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_playlist_items_design_id" ON "playlist_items" ("design_id")`,
    );

    await queryRunner.query(`
      ALTER TABLE "screens"
      ADD COLUMN "current_playlist_id" uuid
    `);
    await queryRunner.query(`
      ALTER TABLE "screens"
      ADD CONSTRAINT "FK_screens_current_playlist_id"
      FOREIGN KEY ("current_playlist_id")
      REFERENCES "playlists" ("id")
      ON DELETE SET NULL
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_screens_current_playlist_id" ON "screens" ("current_playlist_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_screens_current_playlist_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP CONSTRAINT IF EXISTS "FK_screens_current_playlist_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "current_playlist_id"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_playlist_items_design_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_playlist_items_playlist_position"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "playlist_items"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_playlists_org_updated_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "playlists"`);
  }
}
