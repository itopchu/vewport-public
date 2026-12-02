import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 8.0 Track A — first-frame thumbnail extraction for live-preview
 * recordings.
 *
 * Adds `thumbnail_storage_key` (varchar(500), NULL by default) to
 * `live_preview_recordings`. The column carries the bucket-relative key
 * the post-finalize ffmpeg worker writes — `recordings/<orgId>/<id>.thumb.jpg`
 * once a single I-frame has been extracted, encoded as JPEG, and uploaded.
 *
 * NULL semantics:
 *   - All pre-existing rows stay NULL (the worker never ran for them).
 *   - The library list + detail UIs treat NULL as "no thumbnail yet" and
 *     fall back to a generic `<Video />` icon. This is intentional —
 *     thumbnail extraction is best-effort; a recording is fully usable
 *     (and playable) before the thumbnail job has succeeded.
 *
 * Coordination — Session 8.0 Track B's migration touches the SAME
 * `live_preview_recordings` table (it adds nothing here; it creates a
 * NEW `recording_share_tokens` table) and a separate column-add. Both
 * tracks confine themselves to `ADD COLUMN` so there's no rewrite race.
 */
export class AddRecordingThumbnailKey1715800000000 implements MigrationInterface {
  name = 'AddRecordingThumbnailKey1715800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" ADD COLUMN "thumbnail_storage_key" varchar(500)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" DROP COLUMN "thumbnail_storage_key"`,
    );
  }
}
