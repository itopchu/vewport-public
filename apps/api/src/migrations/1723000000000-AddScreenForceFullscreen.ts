import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-screen "Force fullscreen (auto)" operator setting.
 *
 * Adds one additive column to `screens`:
 *
 *  - `force_fullscreen` (boolean) NOT NULL DEFAULT false. When true the paired
 *    player auto-enters fullscreen on the next user gesture and re-enters
 *    whenever fullscreen is lost. Every existing screen reads as `false`, so
 *    the rollout changes nothing until an operator flips the switch.
 *
 * Pure additive + reversible. No index — the column is never queried by, only
 * read on the row.
 */
export class AddScreenForceFullscreen1723000000000 implements MigrationInterface {
  name = 'AddScreenForceFullscreen1723000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "force_fullscreen" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "force_fullscreen"`,
    );
  }
}
