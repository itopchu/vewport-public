import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * External EMBED support for media assets (YouTube / Vimeo / generic
 * webpage URLs framed as a sandboxed iframe — ZERO egress, no bucket
 * object).
 *
 * Three additive changes, all backward-compatible (every existing row keeps
 * its current shape; the new columns default NULL and the existing media
 * kinds are untouched):
 *
 *   1. Add the `'embed'` value to the `media_asset_type_enum`. On Postgres
 *      16 `ALTER TYPE … ADD VALUE` runs fine inside the migration's
 *      transaction because the new value is NOT used elsewhere in this same
 *      migration (we only add columns; no row is inserted/updated with it
 *      here). `IF NOT EXISTS` makes the step idempotent.
 *   2. Add `external_url` (varchar 2048) + `embed_provider` (varchar 16),
 *      both NULL on every uploaded asset — populated only on embed rows.
 *   3. DROP NOT NULL on `storage_key` + `checksum_sha256`: embed assets have
 *      no bucket object and no bytes to hash, so both are NULL for them.
 *      The existing (org, checksum) uniqueness constraint is unaffected —
 *      Postgres treats NULLs as distinct, so many embed rows coexist.
 *
 * Down: drop the two columns and (best-effort) restore the NOT NULL
 * constraints, but ONLY when no embed rows remain (a NULL storage_key /
 * checksum would otherwise make the SET NOT NULL fail). The enum value is
 * intentionally NOT removed on down — Postgres cannot drop an enum value,
 * and a lingering unused value is harmless.
 */
export class MediaEmbedSupport1718800000000 implements MigrationInterface {
  name = 'MediaEmbedSupport1718800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Enum value — own statement, idempotent.
    await queryRunner.query(
      `ALTER TYPE "public"."media_asset_type_enum" ADD VALUE IF NOT EXISTS 'embed'`,
    );

    // 2. New nullable columns.
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "external_url" character varying(2048)`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "embed_provider" character varying(16)`,
    );

    // 3. Drop NOT NULL so embed rows can carry NULL storage_key / checksum.
    await queryRunner.query(
      `ALTER TABLE "media_assets" ALTER COLUMN "storage_key" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ALTER COLUMN "checksum_sha256" DROP NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Best-effort NOT NULL restore — only safe when no embed rows (which
    // legitimately hold NULLs) exist. Guard with a row count so the rollback
    // never fails on a populated table.
    const embedRows = await queryRunner.query(
      `SELECT COUNT(*)::int AS count FROM "media_assets" WHERE "media_type" = 'embed'`,
    );
    const count = Array.isArray(embedRows) && embedRows[0] ? Number(embedRows[0].count) : 0;

    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "embed_provider"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "external_url"`,
    );

    if (count === 0) {
      await queryRunner.query(
        `ALTER TABLE "media_assets" ALTER COLUMN "storage_key" SET NOT NULL`,
      );
      await queryRunner.query(
        `ALTER TABLE "media_assets" ALTER COLUMN "checksum_sha256" SET NOT NULL`,
      );
    }
    // The 'embed' enum value cannot be removed in Postgres; leaving it is
    // harmless. Any embed rows are left as-is (their columns are now gone).
  }
}
