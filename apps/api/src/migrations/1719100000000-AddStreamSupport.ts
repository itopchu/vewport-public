import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * External video STREAM support — play an external live/VOD source (HLS
 * `.m3u8` or progressive `file` mp4/webm) in a real `<video>`, optionally
 * behind an authenticated connection whose secret is encrypted at rest.
 *
 * Three additive, backward-compatible changes (every existing row keeps its
 * current shape; the new column defaults NULL, the new table is empty, and
 * existing media kinds + the `embed` value are untouched):
 *
 *   1. Add the `'stream'` value to `media_asset_type_enum`. Runs fine inside
 *      the migration transaction because the new value is NOT used elsewhere
 *      in this same migration (we only add a column + a table, both of which
 *      reference protocol/auth as varchars — no row is inserted with the new
 *      enum value here). `IF NOT EXISTS` makes it idempotent. The whole
 *      migration therefore does NOT need `transaction:false`.
 *   2. Add `media_assets.stream_protocol` (varchar 16, NULL on every
 *      non-stream row).
 *   3. CREATE TABLE `stream_connections` — the authenticated-connection
 *      sidecar (1:1 with a STREAM media_asset). The auth SECRET lives ONLY
 *      here and ONLY encrypted (`secret_ciphertext`). FK ON DELETE CASCADE
 *      so a stream's credentials are removed with the asset.
 *
 * Down: drop the table + the column. The `'stream'` enum value is
 * intentionally NOT removed — Postgres cannot drop an enum value, and a
 * lingering unused value is harmless.
 */
export class AddStreamSupport1719100000000 implements MigrationInterface {
  name = 'AddStreamSupport1719100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Enum value — own statement, idempotent.
    await queryRunner.query(
      `ALTER TYPE "public"."media_asset_type_enum" ADD VALUE IF NOT EXISTS 'stream'`,
    );

    // 2. New nullable column on media_assets.
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "stream_protocol" character varying(16)`,
    );

    // 3. The authenticated-connection sidecar table.
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "stream_connections" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "media_asset_id" uuid NOT NULL,
        "created_by_user_id" uuid NOT NULL,
        "auth_type" character varying(16) NOT NULL DEFAULT 'none',
        "username" character varying(256),
        "header_name" character varying(128),
        "refresh_endpoint" character varying(2048),
        "secret_ciphertext" text,
        "secret_hint" character varying(8),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_stream_connections" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_stream_connections_media_asset" UNIQUE ("media_asset_id"),
        CONSTRAINT "FK_stream_connections_media_asset" FOREIGN KEY ("media_asset_id")
          REFERENCES "media_assets"("id") ON DELETE CASCADE ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_stream_connections_org" ON "stream_connections" ("organization_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_stream_connections_org"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "stream_connections"`);
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "stream_protocol"`,
    );
    // The 'stream' enum value cannot be removed in Postgres; leaving it is
    // harmless. Any STREAM rows are left as-is (their column is now gone).
  }
}
