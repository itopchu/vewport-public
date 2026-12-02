import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds an operator on/off switch to screens (Decision 2026-05-17 —
 * "disable instead of delete; re-enable when wanted").
 *
 * Pure additive: NOT NULL DEFAULT true, so every existing screen stays
 * enabled and nothing changes behaviourally until an operator toggles
 * a screen off. Reversible via the down migration (drops the column).
 */
export class AddScreenEnabled1715850000000 implements MigrationInterface {
  name = 'AddScreenEnabled1715850000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN "enabled" boolean NOT NULL DEFAULT true`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "screens" DROP COLUMN "enabled"`);
  }
}
