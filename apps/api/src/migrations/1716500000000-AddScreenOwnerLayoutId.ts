import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the `owner_layout_id` column to the `screens` table — the
 * "layout-owned screen" link for the video-wall feature.
 *
 * A layout-owned screen is created from inside the layout editor and
 * displays a slice of the layout canvas. It is still a real `screens`
 * row (it pairs, has status, and counts toward the org's `maxScreens`
 * plan limit), so this is purely an additive nullable FK — no data
 * backfill is needed and every existing screen stays standalone
 * (`owner_layout_id IS NULL`).
 *
 * The FK references `layouts(id)` with `ON DELETE CASCADE`: deleting a
 * layout removes the screens it owns, mirroring how `layouts` itself
 * cascade-deletes with its owning organization. An index on
 * `owner_layout_id` backs the "list the screens owned by this layout"
 * query the layouts module performs.
 *
 * Reversible.
 */
export class AddScreenOwnerLayoutId1716500000000 implements MigrationInterface {
  name = 'AddScreenOwnerLayoutId1716500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN "owner_layout_id" uuid`,
    );

    await queryRunner.query(`
      ALTER TABLE "screens"
        ADD CONSTRAINT "FK_screens_owner_layout"
        FOREIGN KEY ("owner_layout_id") REFERENCES "layouts" ("id") ON DELETE CASCADE
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_screens_owner_layout_id" ON "screens" ("owner_layout_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_screens_owner_layout_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP CONSTRAINT IF EXISTS "FK_screens_owner_layout"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "owner_layout_id"`,
    );
  }
}
