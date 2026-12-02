import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Feature 7 — preview thumbnails for video walls.
 *
 * Adds the `thumbnail_url` column to the `video_walls` table so a wall can
 * carry a low-res preview JPEG just like designs and compositions already
 * do. The column is additive and nullable (no default), so every existing
 * row starts with a NULL thumbnail and backfills lazily the next time the
 * wall is saved in the editor — no data migration required.
 *
 * The `IF NOT EXISTS` / `IF EXISTS` guards make both directions idempotent.
 * Fully reversible — `down` drops the column.
 */
export class VideoWallThumbnailUrl1718600000000 implements MigrationInterface {
  name = 'VideoWallThumbnailUrl1718600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "video_walls" ADD COLUMN IF NOT EXISTS "thumbnail_url" text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "video_walls" DROP COLUMN IF EXISTS "thumbnail_url"`,
    );
  }
}
