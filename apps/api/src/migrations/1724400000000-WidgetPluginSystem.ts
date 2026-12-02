import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * ADR 183 — Third-party widget plugins (SW1 schema).
 *
 * Additive + reversible. Two independent changes:
 *
 *  1. `media_asset_type_enum` gains `'widget_bundle'` — the media type of an
 *     uploaded plugin `.zip`. `ADD VALUE IF NOT EXISTS` runs fine inside the
 *     migration transaction because the value is NOT consumed by any statement
 *     in THIS migration (no row is written with it here), matching migrations
 *     1718800000000 / 1724300000000.
 *
 *  2. `widget_plugins` — the org-private installed-plugin registry. Org-scoped
 *     (organization_id NEVER nullable this wave: no marketplace), with a UNIQUE
 *     (organization_id, slug, version) index so re-uploading a slug+version
 *     replaces rather than duplicates. `bundle_content_id` (nullable) references
 *     the WIDGET_BUNDLE media blob storing the raw `.zip` (quota/GC);
 *     `entry_key` + `object_keys` record the unpacked, token-served objects.
 *
 * Enum type name is `widget_plugins_status_enum` (TypeORM `{table}_{column}_enum`).
 */
export class WidgetPluginSystem1724400000000 implements MigrationInterface {
  name = 'WidgetPluginSystem1724400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Media-type enum value — own statement, idempotent.
    await queryRunner.query(
      `ALTER TYPE "public"."media_asset_type_enum" ADD VALUE IF NOT EXISTS 'widget_bundle'`,
    );

    // 2a. Plugin status enum.
    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."widget_plugins_status_enum" AS ENUM ('draft', 'active', 'disabled');
      EXCEPTION WHEN duplicate_object THEN null;
      END $$;
    `);

    // 2b. Plugin registry table.
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "widget_plugins" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "name" character varying(120) NOT NULL,
        "slug" character varying(140) NOT NULL,
        "version" character varying(40) NOT NULL,
        "bundle_content_id" uuid,
        "entry_key" character varying(1024),
        "object_keys" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "manifest" jsonb NOT NULL,
        "mode" character varying(20) NOT NULL,
        "status" "public"."widget_plugins_status_enum" NOT NULL DEFAULT 'active',
        "created_by_user_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_widget_plugins" PRIMARY KEY ("id"),
        CONSTRAINT "FK_widget_plugins_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "FK_widget_plugins_created_by_user"
          FOREIGN KEY ("created_by_user_id") REFERENCES "users" ("id")
          ON DELETE SET NULL
      )
    `);

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_widget_plugins_org" ON "widget_plugins" ("organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_widget_plugins_org_status" ON "widget_plugins" ("organization_id", "status")`,
    );
    // One row per (org, slug, version) — a re-upload replaces in place.
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_widget_plugins_org_slug_version" ` +
        `ON "widget_plugins" ("organization_id", "slug", "version")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_widget_plugins_org_slug_version"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_widget_plugins_org_status"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_widget_plugins_org"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "widget_plugins"`);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."widget_plugins_status_enum"`,
    );
    // The 'widget_bundle' enum value is intentionally NOT removed: Postgres
    // cannot drop a single enum value without recreating the type, and leaving
    // an unused value is harmless + reversible-safe (re-running up() is a no-op).
  }
}
