import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 6.3 / Track B — Presigned S3 direct uploads.
 *
 * Adds a `pending_upload` state to the `media_asset_status_enum` so rows
 * inserted for a presigned PUT can sit in a pre-finalize limbo without
 * colliding with the existing `processing` bucket (the processor queue
 * only picks up `processing` rows once the browser has PUT to S3 and hit
 * `POST /v1/media/:id/finalize`).
 *
 * We intentionally do NOT drop the value on `down()` — Postgres cannot
 * remove an enum value in-place without recreating the type, and rolling
 * back mid-flight would orphan any row currently in `pending_upload`.
 * The `down` below reverts nothing; a full roll-back requires reverting
 * the CreateMediaAssets migration end-to-end.
 */
export class MediaPendingUpload1715500000000 implements MigrationInterface {
  name = 'MediaPendingUpload1715500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // `ADD VALUE IF NOT EXISTS` is idempotent and safe to re-run on an
    // already-migrated database. It also must be executed outside an
    // explicit transaction block in Postgres ≤13 — TypeORM wraps each
    // migration in a transaction, but `ALTER TYPE … ADD VALUE` was made
    // transaction-safe in PG12, which is our minimum supported version
    // (see DECISIONS #7).
    await queryRunner.query(
      `ALTER TYPE "public"."media_asset_status_enum" ADD VALUE IF NOT EXISTS 'pending_upload'`,
    );
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally a no-op. See class docblock: Postgres cannot drop an
    // individual enum value without recreating the type, and recreating
    // would require rewriting every column referencing the enum. Treat
    // this migration as forward-only.
  }
}
