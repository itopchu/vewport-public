import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Kiosk "full fork", Phase 1 — the dormant `kiosk_devices` substrate.
 *
 * Creates the first-class, SITE-SCOPED kiosk device entity that structurally
 * separates kiosk terminals from the `screens` system (owner decision,
 * deliberately mirroring the video-wall tile fork, migration 1722600000000).
 * A device owns its identity, slug, orientation/resolution, capabilities,
 * kiosk-app binding, and a full set of pairing/heartbeat columns that MIRROR
 * `screens` / `video_wall_tiles` one-for-one — so the later kiosk-native
 * pairing phase reuses the same token-mint + online-state logic with no
 * further migration.
 *
 * DORMANT: nothing reads this table yet. Pairing, the gateway, the player,
 * and quota all still go through `screens` (`device_kind = 'kiosk'`); every
 * existing kiosk runs byte-identically. This migration only adds one new,
 * empty table — so it can ship independently and ahead of the rest of the fork.
 *
 *  - `organization_id` → CASCADE: a vanished org leaves no devices, and the
 *    standard `WHERE organization_id = :orgId` tenant filter applies directly.
 *  - `site_id` → CASCADE: the kiosk system is site-scoped; deleting a site
 *    deletes its devices (mirrors the site FKs on the four kiosk tables,
 *    migration 1722400000000).
 *  - `current_kiosk_app_id` → SET NULL: deleting an app simply drops the
 *    binding (mirrors `screens.current_kiosk_app_id`, migration 1722200000000),
 *    with the same partial index for "which devices run app X".
 *  - `slug` is globally UNIQUE (mirrors `screens.slug` / `video_wall_tiles.slug`)
 *    so a device's player URL is unambiguous and kiosk-native pairing can reuse
 *    the screen slug logic.
 *  - `CK_kiosk_devices_no_token_without_owner` mirrors the screens/tiles CHECK:
 *    a device token can never exist without an owning user.
 *  - `token_hash` gets a partial UNIQUE index from day one (tiles needed the
 *    follow-up 1722700000000 to reach this state): the hash is the sole handle
 *    WS/HTTP device auth resolves a paired device by, so the DB must refuse an
 *    ambiguous second row. Partial (`WHERE token_hash IS NOT NULL`) so unpaired
 *    rows neither collide on NULL nor pay for the index.
 *  - `migrated_from_screen_id` is the provenance stamp reserved for the
 *    eventual kiosk-screens→devices backfill phase.
 *
 * Idempotent (`IF NOT EXISTS`) and fully reversible.
 */
export class CreateKioskDevices1722900000000 implements MigrationInterface {
  name = 'CreateKioskDevices1722900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kiosk_devices" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "site_id" uuid NOT NULL,
        "name" varchar(120) NOT NULL,
        "slug" varchar(64) NOT NULL,
        "orientation" varchar(16) NOT NULL DEFAULT 'landscape',
        "resolution_w" integer NOT NULL DEFAULT 1920,
        "resolution_h" integer NOT NULL DEFAULT 1080,
        "capabilities" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "current_kiosk_app_id" uuid,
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
        CONSTRAINT "PK_kiosk_devices" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_kiosk_devices_slug" UNIQUE ("slug"),
        CONSTRAINT "CK_kiosk_devices_no_token_without_owner"
          CHECK (NOT ("created_by_user_id" IS NULL AND "token_hash" IS NOT NULL)),
        CONSTRAINT "FK_kiosk_devices_organization"
          FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id")
          ON DELETE CASCADE,
        CONSTRAINT "FK_kiosk_devices_site"
          FOREIGN KEY ("site_id")
          REFERENCES "sites"("id")
          ON DELETE CASCADE,
        CONSTRAINT "FK_kiosk_devices_current_kiosk_app"
          FOREIGN KEY ("current_kiosk_app_id")
          REFERENCES "kiosk_apps"("id")
          ON DELETE SET NULL
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_kiosk_devices_org_created_at"
        ON "kiosk_devices" ("organization_id", "created_at")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_kiosk_devices_org_status"
        ON "kiosk_devices" ("organization_id", "status")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_kiosk_devices_org_site"
        ON "kiosk_devices" ("organization_id", "site_id")
    `);
    // Partial index: "which devices run app X" without taxing the
    // (overwhelmingly NULL) common case — mirrors 1722200000000.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_kiosk_devices_current_kiosk_app_id"
        ON "kiosk_devices" ("current_kiosk_app_id")
        WHERE "current_kiosk_app_id" IS NOT NULL
    `);
    // Partial UNIQUE: the future WS-auth token-hash lookup — created UNIQUE
    // from day one (the tiles' 1722600000000 + 1722700000000 end state).
    // Empty while every row is unpaired, so it costs nothing until pairing.
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_kiosk_devices_token_hash"
        ON "kiosk_devices" ("token_hash")
        WHERE "token_hash" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_kiosk_devices_token_hash"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_kiosk_devices_current_kiosk_app_id"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_kiosk_devices_org_site"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_kiosk_devices_org_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_kiosk_devices_org_created_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "kiosk_devices"`);
  }
}
