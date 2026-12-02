import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the screen-level emergency takeover URL (Phase 4 — composition
 * redesign). When set, this URL is rendered full-screen and OVERRIDES
 * every other content source (layout / schedule / livestream / playlist /
 * design) until cleared — resolver priority 0. It is rendered through the
 * existing `kind:'livestream'` player payload arm so no new player branch
 * is needed.
 *
 * Pure additive: a nullable varchar(2048) column, so every existing
 * screen keeps `emergency_override_url = NULL` and nothing changes
 * behaviourally until an operator sets an override. Reversible (down
 * drops the column). Idempotent guards (IF NOT EXISTS / IF EXISTS) mirror
 * the other additive screen migrations so a partial re-run is safe.
 */
export class ScreenAddEmergencyOverrideUrl1717700000000
  implements MigrationInterface
{
  name = 'ScreenAddEmergencyOverrideUrl1717700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "emergency_override_url" varchar(2048)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "emergency_override_url"`,
    );
  }
}
