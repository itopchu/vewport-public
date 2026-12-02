import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 7 — step 3 of 3 (the actual column drop).
 *
 * Drops the legacy direct-content columns now that every screen resolves
 * content through a Playlist (BackfillScreenAutoPlaylists1718000000000) and
 * every design schedule has been repointed at a Playlist
 * (MigrateScheduleDesignToPlaylist1718100000000):
 *
 *   - `screens.current_design_id`      (+ FK FK_screens_current_design_id,
 *                                          + index IDX_screens_current_design_id)
 *   - `screens.current_livestream_url`
 *   - `playlist_items.design_id`       (+ FK FK_playlist_items_design,
 *                                          + index IDX_playlist_items_design_id)
 *
 * Constraint / index names match the originals exactly:
 *   - current_design_id added by 1714200000000-AddCurrentDesignIdToScreens
 *   - current_livestream_url added by 1715860000000-AddScreenLivestreamUrl
 *   - design_id (FK + index) created by 1714400000000-CreatePlaylists,
 *     relaxed to nullable by 1717500000000-PlaylistItemAddCompositionId.
 *
 * Reversible — but NOT data-restoring. `down()` re-adds the columns as
 * NULLABLE with their original FK + index, so the schema shape is restored
 * and the app boots, but the original per-screen / per-item content values
 * are GONE (they were never copied back out of the playlists this phase
 * created). A genuine restore must come from a pre-Phase-7 backup. This is
 * the documented data-loss boundary of the column drop.
 */
export class DropLegacyContentColumns1718200000000
  implements MigrationInterface
{
  name = 'DropLegacyContentColumns1718200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ── playlist_items.design_id ──────────────────────────────────────
    await queryRunner.query(
      `ALTER TABLE "playlist_items" DROP CONSTRAINT IF EXISTS "FK_playlist_items_design"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_playlist_items_design_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "playlist_items" DROP COLUMN IF EXISTS "design_id"`,
    );

    // ── screens.current_design_id ─────────────────────────────────────
    await queryRunner.query(
      `ALTER TABLE "screens" DROP CONSTRAINT IF EXISTS "FK_screens_current_design_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_screens_current_design_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "current_design_id"`,
    );

    // ── screens.current_livestream_url ────────────────────────────────
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "current_livestream_url"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Schema-only restore (columns return NULLABLE; original values are
    // NOT recoverable from this migration — see the class doc).

    // ── screens.current_livestream_url ────────────────────────────────
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "current_livestream_url" text`,
    );

    // ── screens.current_design_id ─────────────────────────────────────
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "current_design_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens"
         ADD CONSTRAINT "FK_screens_current_design_id"
         FOREIGN KEY ("current_design_id")
         REFERENCES "designs" ("id") ON DELETE SET NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_screens_current_design_id" ON "screens" ("current_design_id")`,
    );

    // ── playlist_items.design_id ──────────────────────────────────────
    await queryRunner.query(
      `ALTER TABLE "playlist_items" ADD COLUMN IF NOT EXISTS "design_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "playlist_items"
         ADD CONSTRAINT "FK_playlist_items_design"
         FOREIGN KEY ("design_id")
         REFERENCES "designs" ("id") ON DELETE RESTRICT`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_playlist_items_design_id" ON "playlist_items" ("design_id")`,
    );
  }
}
