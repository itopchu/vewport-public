import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Add four nullable columns to `screens` to back the low-resolution
 * snapshot pipeline (Phase A of the snapshot rollout).
 *
 * - `snapshot_key`           — S3/MinIO object key for the current frame.
 *                              Overwrite-in-place; never versioned.
 * - `snapshot_updated_at`    — wall-clock when the last commit landed.
 *                              Drives staleness banners on the dashboard.
 * - `snapshot_content_hash`  — SHA-256 (hex) of the JPEG bytes. Used as
 *                              the dedup gate: identical hash → commit
 *                              early-returns `{ skipped: true }` so the
 *                              dashboard query isn't invalidated for a
 *                              no-op frame.
 * - `snapshot_state`         — one of `available | unavailable_iframe |
 *                              unavailable_cors`. iframe/cors states are
 *                              sentinels so the dashboard shows a labelled
 *                              placeholder instead of a stale image when
 *                              the player physically can't capture.
 *
 * All four are nullable: existing screens start with no snapshot. The
 * pipeline populates them lazily on the first commit per screen.
 */
export class AddScreenSnapshotColumns1717300000000 implements MigrationInterface {
  name = 'AddScreenSnapshotColumns1717300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "snapshot_key" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "snapshot_updated_at" timestamptz`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "snapshot_content_hash" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "snapshot_state" text`,
    );
    // Cheap CHECK so a typo from a future migration / direct UPDATE can't
    // poison the column with an unknown sentinel the dashboard doesn't
    // know how to render.
    await queryRunner.query(
      `ALTER TABLE "screens"
         ADD CONSTRAINT "CK_screens_snapshot_state"
         CHECK ("snapshot_state" IS NULL
                OR "snapshot_state" IN ('available', 'unavailable_iframe', 'unavailable_cors'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" DROP CONSTRAINT IF EXISTS "CK_screens_snapshot_state"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "snapshot_state"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "snapshot_content_hash"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "snapshot_updated_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "snapshot_key"`,
    );
  }
}
