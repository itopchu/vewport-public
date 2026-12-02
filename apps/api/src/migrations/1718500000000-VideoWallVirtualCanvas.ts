import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 8 camera model — adds the virtual-canvas dimensions to the
 * `video_walls` table.
 *
 * A video wall is now an explicit `virtual_w` × `virtual_h` logical-pixel
 * canvas: playlists are placed onto regions of it (zones) and each physical
 * screen crops a viewport rectangle out of it (screenBindings). Both columns
 * are additive and NOT NULL with a sensible 1920×1080 default, so every
 * existing row backfills to a 1080p canvas with no data migration.
 *
 * The `IF NOT EXISTS` / `IF EXISTS` guards make both directions idempotent.
 * Fully reversible — `down` drops the two columns.
 */
export class VideoWallVirtualCanvas1718500000000 implements MigrationInterface {
  name = 'VideoWallVirtualCanvas1718500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "video_walls" ADD COLUMN IF NOT EXISTS "virtual_w" int NOT NULL DEFAULT 1920`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_walls" ADD COLUMN IF NOT EXISTS "virtual_h" int NOT NULL DEFAULT 1080`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "video_walls" DROP COLUMN IF EXISTS "virtual_h"`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_walls" DROP COLUMN IF EXISTS "virtual_w"`,
    );
  }
}
