import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 3 of the composition redesign — step 1 (additive, reversible).
 *
 * `playlist_items` gains a nullable `composition_id` (FK → compositions,
 * ON DELETE RESTRICT) so a playlist item can reference a Composition
 * instead of a raw Design. `design_id` is relaxed from NOT NULL to
 * nullable: after the backfill (step 2) a composition-native item leaves
 * `design_id` null, while design-bearing rows keep it populated through
 * the deprecation window (dropped in a later phase).
 *
 * This migration only widens the schema — no rows change. The backfill
 * that populates `composition_id` is the separate
 * `1717600000000-BackfillPlaylistItemCompositions` so a failed/partial
 * backfill never blocks the additive column from existing.
 */
export class PlaylistItemAddCompositionId1717500000000
  implements MigrationInterface
{
  name = 'PlaylistItemAddCompositionId1717500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "playlist_items" ADD COLUMN IF NOT EXISTS "composition_id" uuid`,
    );

    // The content reference moves to composition_id; design_id becomes
    // optional. A pre-existing NOT NULL would block composition-native
    // inserts, so drop it.
    await queryRunner.query(
      `ALTER TABLE "playlist_items" ALTER COLUMN "design_id" DROP NOT NULL`,
    );

    await queryRunner.query(
      `ALTER TABLE "playlist_items"
         ADD CONSTRAINT "FK_playlist_items_composition_id"
         FOREIGN KEY ("composition_id") REFERENCES "compositions" ("id")
         ON DELETE RESTRICT`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_playlist_items_composition_id"
         ON "playlist_items" ("composition_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_playlist_items_composition_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "playlist_items" DROP CONSTRAINT IF EXISTS "FK_playlist_items_composition_id"`,
    );
    // Restoring NOT NULL is only safe if every row still has a design_id.
    // Composition-native rows (design_id NULL) would block it, so we
    // leave design_id nullable on down — a strictly wider schema, which
    // is the conservative reversible choice.
    await queryRunner.query(
      `ALTER TABLE "playlist_items" DROP COLUMN IF EXISTS "composition_id"`,
    );
  }
}
