import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Interactive-kiosk layer, Phase 3 — binds a Kiosk App to a screen.
 *
 * Adds `screens.current_kiosk_app_id` (nullable uuid) with an FK to
 * `kiosk_apps(id)` `ON DELETE SET NULL`: deleting a kiosk app simply drops the
 * binding (the screen falls back to plain signage). Pure additive — every
 * existing screen reads NULL (no kiosk overlay), so nothing changes until an
 * operator assigns an app. A partial index keeps "which screens run app X"
 * lookups cheap without taxing the (overwhelmingly NULL) common case.
 */
export class AddScreenKioskApp1722200000000 implements MigrationInterface {
  name = 'AddScreenKioskApp1722200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "current_kiosk_app_id" uuid`,
    );
    await queryRunner.query(`
      ALTER TABLE "screens"
      ADD CONSTRAINT "FK_screens_current_kiosk_app"
      FOREIGN KEY ("current_kiosk_app_id") REFERENCES "kiosk_apps" ("id") ON DELETE SET NULL
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_screens_current_kiosk_app_id" ON "screens" ("current_kiosk_app_id") WHERE "current_kiosk_app_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_screens_current_kiosk_app_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP CONSTRAINT IF EXISTS "FK_screens_current_kiosk_app"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "current_kiosk_app_id"`,
    );
  }
}
