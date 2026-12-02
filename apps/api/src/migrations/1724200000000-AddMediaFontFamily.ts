import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Org brand fonts (ADR 179).
 *
 * Adds one additive, NULLABLE column to `media_assets`:
 *
 *  - `font_family` varchar(256) NULL — the operator-chosen CSS/display family
 *    name for a FONT-type upload (the value a text element persists as its
 *    `fontFamily`, and the name the designer/player register the FontFace
 *    under). NULL on every existing row and on every non-font upload, so the
 *    change is fully backward-compatible — no data backfill, no index, and a
 *    NULL column needs no in-place table rewrite.
 */
export class AddMediaFontFamily1724200000000 implements MigrationInterface {
  name = 'AddMediaFontFamily1724200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "font_family" varchar(256)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "font_family"`,
    );
  }
}
