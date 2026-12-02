import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 8.1 Track A — HLS conversion for live-preview recordings.
 *
 * Adds two nullable columns to `live_preview_recordings`:
 *
 *   - `hls_manifest_key`  varchar(500)
 *       Bucket-relative key of the master.m3u8 emitted by the post-
 *       finalize transcode worker (e.g.
 *       `recordings/<orgId>/<recordingId>/hls/master.m3u8`).
 *
 *   - `transcode_status`  varchar(32)
 *       One of `pending` | `processing` | `succeeded` | `failed`.
 *       NULL means the transcode was never enqueued (pre-Track-A row,
 *       or a rare race where finalize succeeded but the producer-side
 *       enqueue threw).
 *
 * Both columns are nullable so the migration is forward-only safe on a
 * non-empty `preview_recordings` table — back-fill happens lazily when
 * the worker drains a fresh enqueue. The api endpoint
 * `GET /v1/preview-recordings/:id/manifest.m3u8` returns 409
 * `TRANSCODE_NOT_READY` until `transcode_status = 'succeeded'`.
 *
 * No CHECK constraint on `transcode_status` — the column is varchar
 * to allow future states without an `ALTER TYPE … ADD VALUE` (which
 * Postgres only supports forward; rolling back an enum addition is
 * surgical). The api validates the value via the
 * `PreviewRecordingTranscodeStatus` shared type.
 *
 * The `down()` migration drops the columns in reverse order; both
 * are safe to drop because no other table references them.
 */
export class AddRecordingHlsColumns1715820000000
  implements MigrationInterface
{
  name = 'AddRecordingHlsColumns1715820000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" ADD COLUMN "hls_manifest_key" varchar(500) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" ADD COLUMN "transcode_status" varchar(32) NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" DROP COLUMN "transcode_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" DROP COLUMN "hls_manifest_key"`,
    );
  }
}
