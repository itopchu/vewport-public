import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Drops the `default_duration` column from the `designs` table.
 *
 * Conceptually a design is duration-independent — playback timing belongs
 * to the playlist item (or schedule) that references the design, never to
 * the design itself. The UI-side decoupling already shipped; this removes
 * the field from the data model so nobody re-derives the wrong mental
 * model from the API surface.
 *
 * `up()` is a two-step operation:
 *   1. Backfill pre-pass — every `playlist_items` row whose
 *      `duration_seconds_override` is NULL inherits the referenced design's
 *      old `default_duration`. Before this change a NULL override fell back
 *      to `design.default_duration` at resolve time; persisting that value
 *      now means existing playback timing is unchanged after the column is
 *      gone.
 *   2. Drop `designs.default_duration`.
 *
 * `down()` is genuinely reversible: it re-adds the column as
 * `NOT NULL DEFAULT 10`. The original per-row values cannot be recovered
 * (they have been folded into playlist items), so every design resets to
 * the schema default of 10 — which is exactly what a fresh column would
 * have been anyway.
 */
export class DropDesignDefaultDuration1715900000000
  implements MigrationInterface
{
  name = 'DropDesignDefaultDuration1715900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Backfill: freeze each playlist item's effective duration so that
    //    removing the column does not change any screen's playback timing.
    await queryRunner.query(`
      UPDATE "playlist_items" AS pi
      SET "duration_seconds_override" = d."default_duration"
      FROM "designs" AS d
      WHERE pi."design_id" = d."id"
        AND pi."duration_seconds_override" IS NULL
    `);

    // 2. Drop the now-redundant column.
    await queryRunner.query(
      `ALTER TABLE "designs" DROP COLUMN "default_duration"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Re-add the column with the historical default. Per-design values
    // cannot be restored (they were merged into playlist_items), so every
    // row gets the default of 10 — identical to a freshly added column.
    await queryRunner.query(
      `ALTER TABLE "designs" ADD COLUMN "default_duration" integer NOT NULL DEFAULT 10`,
    );
  }
}
