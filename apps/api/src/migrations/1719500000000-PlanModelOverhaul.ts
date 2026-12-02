import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Plan-model overhaul:
 *  - Adds the CUSTOM tier to the org plan enum (build-your-own, quantity-billed).
 *  - Adds `seat_addon_quantity` (Custom extra seats) and `free_expires_at`
 *    (FREE 3-month complimentary period) to organizations.
 *  - Backfills the free-expiry clock from each FREE org's creation date.
 *  - Re-snapshots `limits` to the new model: only screens/storage/seats are
 *    real caps; designs + preview recordings are unlimited everywhere.
 *
 * Postgres can add an enum value inside a transaction (PG 12+) as long as the
 * new value is not referenced in the same transaction — this migration never
 * sets a row to 'custom', so it is safe.
 */
const U = String(Number.MAX_SAFE_INTEGER); // 9007199254740991 — "unlimited"

export class PlanModelOverhaul1719500000000 implements MigrationInterface {
  name = 'PlanModelOverhaul1719500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."org_plan_enum" ADD VALUE IF NOT EXISTS 'custom'`,
    );

    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "seat_addon_quantity" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "free_expires_at" TIMESTAMP WITH TIME ZONE`,
    );

    // FREE orgs: start the 3-month playback window from when they were created.
    // NOTE: @CreateDateColumn has no explicit name, so the column is the
    // camelCase "createdAt" (quoted), not snake_case.
    await queryRunner.query(
      `UPDATE "organizations"
         SET "free_expires_at" = "createdAt" + INTERVAL '3 months'
       WHERE "plan" = 'free' AND "free_expires_at" IS NULL`,
    );

    // Re-snapshot limits to the new model. The enforcement path recomputes
    // from the plan anyway, but keep the stored snapshot truthful for display.
    await queryRunner.query(
      `UPDATE "organizations"
         SET "limits" = '{"maxScreens":1,"maxStorage":100,"maxDesigns":${U},"maxUsers":1,"maxPreviewRecordings":${U}}'::jsonb
       WHERE "plan" = 'free'`,
    );
    await queryRunner.query(
      `UPDATE "organizations"
         SET "limits" = '{"maxScreens":3,"maxStorage":5000,"maxDesigns":${U},"maxUsers":3,"maxPreviewRecordings":${U}}'::jsonb
       WHERE "plan" = 'starter'`,
    );
    await queryRunner.query(
      `UPDATE "organizations"
         SET "limits" = '{"maxScreens":10,"maxStorage":50000,"maxDesigns":${U},"maxUsers":10,"maxPreviewRecordings":${U}}'::jsonb
       WHERE "plan" = 'professional'`,
    );
    // Legacy business/enterprise rows → unlimited snapshot (no longer sold).
    await queryRunner.query(
      `UPDATE "organizations"
         SET "limits" = '{"maxScreens":${U},"maxStorage":${U},"maxDesigns":${U},"maxUsers":${U},"maxPreviewRecordings":${U}}'::jsonb
       WHERE "plan" IN ('business','enterprise')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "free_expires_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "seat_addon_quantity"`,
    );
    // Postgres cannot drop a value from an enum, so 'custom' remains in
    // org_plan_enum after rollback. Harmless — nothing references it post-down.
  }
}
