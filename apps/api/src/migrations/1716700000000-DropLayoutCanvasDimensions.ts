import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Drop the fixed `canvas_w` / `canvas_h` columns from the `layouts`
 * table.
 *
 * A layout is now an unbounded playground — screens placed onto it
 * define the actual physical extent. The editor scales to fit whatever
 * content is on the layout instead of to a pre-declared canvas size, so
 * the columns no longer carry meaning.
 *
 * Reversible: `down()` re-creates the columns with a sane default so
 * existing rows (and code rolled back to before this migration) keep
 * working.
 */
export class DropLayoutCanvasDimensions1716700000000
  implements MigrationInterface
{
  name = 'DropLayoutCanvasDimensions1716700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "layouts" DROP COLUMN "canvas_w"`);
    await queryRunner.query(`ALTER TABLE "layouts" DROP COLUMN "canvas_h"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Recreate as nullable so the down-migration succeeds on a table
    // populated since `up()` ran; backfill a default so the column can
    // then be set NOT NULL.
    await queryRunner.query(
      `ALTER TABLE "layouts" ADD COLUMN "canvas_w" integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "layouts" ADD COLUMN "canvas_h" integer`,
    );
    await queryRunner.query(
      `UPDATE "layouts" SET "canvas_w" = 1920 WHERE "canvas_w" IS NULL`,
    );
    await queryRunner.query(
      `UPDATE "layouts" SET "canvas_h" = 1080 WHERE "canvas_h" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "layouts" ALTER COLUMN "canvas_w" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "layouts" ALTER COLUMN "canvas_h" SET NOT NULL`,
    );
  }
}
