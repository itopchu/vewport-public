import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 6.3 / Track A — Video HLS ladder.
 *
 * Adds three columns to `media_assets` so the media worker can persist the
 * output of an FFmpeg bitrate ladder (360p → 4K):
 *
 *   - `renditions`        — jsonb array of `MediaRendition` rows, one per ladder
 *                           rung actually authored. `[]` for non-video / skipped
 *                           assets.
 *   - `hls_manifest_key`  — object-store key of the master `.m3u8` playlist,
 *                           or NULL if transcode has not succeeded.
 *   - `transcode_status`  — 'pending' | 'processing' | 'succeeded' | 'failed'
 *                           | 'skipped'. `CHECK` constrained so any future
 *                           code path must pick a known state.
 *
 * Existing non-video rows are bulk-seeded to `skipped` so the worker never
 * re-processes them; existing video rows stay at the `pending` default and
 * will be re-enqueued by the next upload or manual backfill.
 */
export class MediaRenditions1715400000000 implements MigrationInterface {
  name = 'MediaRenditions1715400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN "renditions" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN "hls_manifest_key" varchar(512)`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN "transcode_status" varchar(16) NOT NULL DEFAULT 'pending'`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD CONSTRAINT "CHK_media_assets_transcode_status" ` +
        `CHECK ("transcode_status" IN ('pending','processing','succeeded','failed','skipped'))`,
    );
    // Non-video assets do not participate in HLS transcode — mark them
    // terminal so dashboards + retry sweeps can filter them out cleanly.
    await queryRunner.query(
      `UPDATE "media_assets" SET "transcode_status" = 'skipped' ` +
        `WHERE "mime_type" NOT LIKE 'video/%'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP CONSTRAINT "CHK_media_assets_transcode_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN "transcode_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN "hls_manifest_key"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN "renditions"`,
    );
  }
}
