import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 3 of the composition redesign — step 2 (data backfill).
 *
 * Wraps every Design currently used by a playlist item in a single-
 * placement auto-Composition (`is_auto = true`, hidden from the library)
 * and repoints the items at it. One composition per DISTINCT design
 * (shared across items that use the same design), so the library isn't
 * flooded with duplicates. The auto-composition's canvas matches the
 * design's dimensions and holds one full-bleed `design` placement, so
 * the player can transparently unwrap it back to the original design
 * until the composition renderer ships (Phase 4).
 *
 * Idempotent: only touches items with `composition_id IS NULL`. A re-run
 * finds none and is a no-op. Runs inside the migration's transaction, so
 * the INSERT-then-UPDATE is atomic.
 */
export class BackfillPlaylistItemCompositions1717600000000
  implements MigrationInterface
{
  name = 'BackfillPlaylistItemCompositions1717600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const result: unknown = await queryRunner.query(`
      WITH distinct_designs AS (
        SELECT DISTINCT pi.design_id AS design_id,
               d.organization_id,
               d.name,
               d.width,
               d.height,
               d.created_by_id
          FROM "playlist_items" pi
          JOIN "designs" d ON d.id = pi.design_id
         WHERE pi.composition_id IS NULL
           AND pi.design_id IS NOT NULL
      ),
      created AS (
        INSERT INTO "compositions" (
          "id", "organization_id", "name", "description",
          "canvas_w", "canvas_h", "background_color", "placements",
          "thumbnail_url", "status", "current_version", "is_auto",
          "created_by_id", "last_edited_by_id", "created_at", "updated_at"
        )
        SELECT
          uuid_generate_v4(),
          dd.organization_id,
          dd.name,
          NULL,
          dd.width,
          dd.height,
          NULL,
          jsonb_build_array(jsonb_build_object(
            'id', replace(uuid_generate_v4()::text, '-', ''),
            'transform', jsonb_build_object(
              'x', 0, 'y', 0, 'w', dd.width, 'h', dd.height, 'zIndex', 0
            ),
            'content', jsonb_build_object(
              'kind', 'design', 'designId', dd.design_id::text
            ),
            'fitMode', 'contain',
            'opacity', 1
          )),
          NULL,
          'published'::"public"."composition_status_enum",
          1,
          true,
          dd.created_by_id,
          dd.created_by_id,
          now(),
          now()
        FROM distinct_designs dd
        RETURNING "id" AS composition_id,
                  ("placements" -> 0 -> 'content' ->> 'designId') AS design_id
      )
      UPDATE "playlist_items" pi
         SET "composition_id" = c.composition_id
        FROM created c
       WHERE pi."design_id"::text = c.design_id
         AND pi."composition_id" IS NULL
    `);

    const updated = Array.isArray(result) ? result.length : 0;
    // eslint-disable-next-line no-console
    console.log(
      '[BackfillPlaylistItemCompositions1717600000000] wrapped designs into auto-compositions and repointed playlist items (affected rows reported by driver: ' +
        String(updated) +
        ').',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Detach items from their auto-compositions, then drop the now-
    // unreferenced auto-compositions this backfill (and the add-item
    // shim) created. design_id is still populated on those rows, so the
    // resolver falls back to it.
    await queryRunner.query(`
      UPDATE "playlist_items" pi
         SET "composition_id" = NULL
        FROM "compositions" c
       WHERE pi."composition_id" = c."id"
         AND c."is_auto" = true
    `);
    await queryRunner.query(`
      DELETE FROM "compositions" c
       WHERE c."is_auto" = true
         AND NOT EXISTS (
           SELECT 1 FROM "playlist_items" pi WHERE pi."composition_id" = c."id"
         )
    `);
  }
}
