import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the screen-level livestream URL carrier (livestream vertical,
 * 2026-05-18). A screen can show a full-screen livestream/embed instead
 * of a design or playlist; the URL lives here and is mutually exclusive
 * with current_design_id / current_playlist_id (enforced in
 * ScreensService, mirroring the existing design↔playlist mutex).
 *
 * Pure additive: nullable text column, so every existing screen keeps
 * current_livestream_url = NULL and nothing changes behaviourally until
 * an operator assigns a livestream. Reversible (down drops the column).
 */
export class AddScreenLivestreamUrl1715860000000 implements MigrationInterface {
  name = 'AddScreenLivestreamUrl1715860000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN "current_livestream_url" text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN "current_livestream_url"`,
    );
  }
}
