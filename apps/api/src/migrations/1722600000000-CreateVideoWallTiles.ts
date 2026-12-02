import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Video-wall "full fork", Phase 1 — the dormant `video_wall_tiles` substrate.
 *
 * Creates the first-class, viewport-only tile entity that structurally separates
 * a video wall's tiles from the `screens` system. A tile owns its identity,
 * slug, aspect/resolution, `viewport` slice of the wall canvas, and a full set
 * of pairing/heartbeat columns that MIRROR `screens` one-for-one — so the later
 * wall-native-pairing phase reuses the same token-mint + online-state logic
 * with no further migration.
 *
 * DORMANT: nothing reads this table yet. The resolver, pairing, player, and
 * editor all still go through `video_walls.screen_bindings`; every existing wall
 * resolves byte-identically. This migration only adds one new, empty table — so
 * it can ship independently and ahead of the rest of the fork.
 *
 *  - `video_wall_id`   → CASCADE: deleting a wall deletes its tiles.
 *  - `organization_id` (denormalized) → CASCADE: a vanished org leaves no tiles,
 *    and the standard `WHERE organization_id = :orgId` tenant filter applies
 *    without a join to `video_walls`.
 *  - `slug` is globally UNIQUE (mirrors `screens.slug`) so a tile's player URL is
 *    unambiguous and Phase-3 pairing can reuse the screen slug logic.
 *  - `CK_video_wall_tiles_no_token_without_owner` mirrors the screens CHECK: a
 *    device token can never exist without an owning user.
 *  - `migrated_from_screen_id` is the Phase-6 backfill provenance stamp.
 *
 * Idempotent (`IF NOT EXISTS`) and fully reversible.
 */
export class CreateVideoWallTiles1722600000000 implements MigrationInterface {
  name = 'CreateVideoWallTiles1722600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "video_wall_tiles" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "video_wall_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "name" varchar(120) NOT NULL,
        "slug" varchar(64) NOT NULL,
        "aspect_w" integer NOT NULL DEFAULT 16,
        "aspect_h" integer NOT NULL DEFAULT 9,
        "resolution_w" integer NOT NULL DEFAULT 1920,
        "resolution_h" integer NOT NULL DEFAULT 1080,
        "orientation" varchar(16) NOT NULL DEFAULT 'landscape',
        "viewport" jsonb NOT NULL DEFAULT '{"x":0,"y":0,"w":1920,"h":1080}'::jsonb,
        "physical" jsonb,
        "position_index" integer NOT NULL DEFAULT 0,
        "status" varchar(16) NOT NULL DEFAULT 'pairing',
        "enabled" boolean NOT NULL DEFAULT true,
        "created_by_user_id" uuid,
        "token_hash" varchar(128),
        "token_issued_at" timestamptz,
        "last_seen_at" timestamptz,
        "last_ip" varchar(64),
        "user_agent" text,
        "migrated_from_screen_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_video_wall_tiles" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_video_wall_tiles_slug" UNIQUE ("slug"),
        CONSTRAINT "CK_video_wall_tiles_no_token_without_owner"
          CHECK (NOT ("created_by_user_id" IS NULL AND "token_hash" IS NOT NULL)),
        CONSTRAINT "FK_video_wall_tiles_video_wall"
          FOREIGN KEY ("video_wall_id")
          REFERENCES "video_walls"("id")
          ON DELETE CASCADE,
        CONSTRAINT "FK_video_wall_tiles_organization"
          FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id")
          ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_video_wall_tiles_video_wall_id"
        ON "video_wall_tiles" ("video_wall_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_video_wall_tiles_org_created_at"
        ON "video_wall_tiles" ("organization_id", "created_at")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_video_wall_tiles_org_status"
        ON "video_wall_tiles" ("organization_id", "status")
    `);
    // Partial index: the Phase-3 WS-auth token-hash lookup. Empty while every
    // row is unpaired (token_hash NULL), so it costs nothing until pairing.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_video_wall_tiles_token_hash"
        ON "video_wall_tiles" ("token_hash")
        WHERE "token_hash" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_video_wall_tiles_token_hash"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_video_wall_tiles_org_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_video_wall_tiles_org_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_video_wall_tiles_video_wall_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "video_wall_tiles"`);
  }
}
