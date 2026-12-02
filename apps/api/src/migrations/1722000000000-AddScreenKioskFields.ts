import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Interactive-kiosk layer, Phase 1 — promotes a screen from a passive signage
 * display to (optionally) an interactive kiosk.
 *
 * Adds two additive columns to `screens`:
 *
 *  - `device_kind` (enum `screen_device_kind_enum`: 'display' | 'kiosk') NOT
 *    NULL DEFAULT 'display'. Every existing screen reads as a DISPLAY, so the
 *    rollout changes nothing until an operator promotes a screen to KIOSK.
 *  - `capabilities` (jsonb) NOT NULL DEFAULT '{}'. Operator-declared hardware
 *    capabilities (touch / printer / paymentTerminal / scanner / nfc /
 *    cashDrawer); absent keys read as false.
 *
 * Pure additive + reversible. The enum type name follows the repo convention
 * (`CREATE TYPE "public"."screen_*_enum"`, mirroring screen_status_enum /
 * screen_orientation_enum) so the TypeORM `@Column({ type: 'enum' })` resolves
 * against it.
 */
export class AddScreenKioskFields1722000000000 implements MigrationInterface {
  name = 'AddScreenKioskFields1722000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."screen_device_kind_enum" AS ENUM ('display', 'kiosk');
      EXCEPTION WHEN duplicate_object THEN null;
      END $$;
    `);
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "device_kind" "public"."screen_device_kind_enum" NOT NULL DEFAULT 'display'`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "capabilities" jsonb NOT NULL DEFAULT '{}'::jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "capabilities"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "device_kind"`,
    );
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."screen_device_kind_enum"`,
    );
  }
}
