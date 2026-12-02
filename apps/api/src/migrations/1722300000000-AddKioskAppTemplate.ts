import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Kiosk Templates (Tier-1 order-view design system) — adds the template fields
 * to `kiosk_apps` so an app can be a first-party Vewport template
 * (`source='template'`) branded via a theme. Additive + nullable, so every
 * existing app (hosted/url/design) is untouched.
 *
 *   - `template_id` — the chosen template id (references KIOSK_TEMPLATES).
 *   - `theme`       — jsonb brand/content customization (KioskTheme).
 */
export class AddKioskAppTemplate1722300000000 implements MigrationInterface {
  name = 'AddKioskAppTemplate1722300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "kiosk_apps" ADD COLUMN IF NOT EXISTS "template_id" varchar(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "kiosk_apps" ADD COLUMN IF NOT EXISTS "theme" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "kiosk_apps" DROP COLUMN IF EXISTS "theme"`,
    );
    await queryRunner.query(
      `ALTER TABLE "kiosk_apps" DROP COLUMN IF EXISTS "template_id"`,
    );
  }
}
