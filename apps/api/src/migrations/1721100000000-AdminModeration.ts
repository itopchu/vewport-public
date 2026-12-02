import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Platform-owner moderation (Workstream E) — inspect + takedown.
 *
 * Additive, nullable moderation columns on four tables:
 *
 *  - `organizations.suspended_at` / `suspended_reason` — platform-level
 *    suspension. While set, TenantGuard refuses EVERY org-scoped request
 *    (reads included, 403 ORG_SUSPENDED) and the org's screens black out.
 *    The reason is staff-internal (audit trail / admin console only) and
 *    is never surfaced to the suspended operator.
 *  - `media_assets.disabled_at` / `disabled_reason` — content takedown.
 *    The asset is preserved but skipped by player content resolution and
 *    refused by publish/assign paths; the owning operator sees a
 *    "Disabled by Vewport: <reason>" badge.
 *  - `designs.disabled_at` / `disabled_reason` — same pair for designs.
 *  - `screens.moderation_disabled_at` / `moderation_disabled_reason` —
 *    per-screen blackout, resolved exactly like the operator's own
 *    `enabled = false` switch (player renders solid black) but only
 *    platform staff can clear it. Named `moderation_*` so it can never
 *    be confused with the operator-owned `enabled` flag.
 *
 * A partial index on `organizations(suspended_at) WHERE suspended_at IS
 * NOT NULL` keeps "is anything suspended" admin queries cheap without
 * taxing the (overwhelmingly NULL) common case.
 *
 * Pure additive — every existing row reads as "not moderated", so the
 * rollout changes nothing until a SUPER_ADMIN stamps a row.
 */
export class AdminModeration1721100000000 implements MigrationInterface {
  name = 'AdminModeration1721100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "suspended_at" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "suspended_reason" text NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_organizations_suspended_at" ON "organizations" ("suspended_at") WHERE "suspended_at" IS NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "disabled_at" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "disabled_reason" text NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "designs" ADD COLUMN IF NOT EXISTS "disabled_at" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "designs" ADD COLUMN IF NOT EXISTS "disabled_reason" text NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "moderation_disabled_at" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "moderation_disabled_reason" text NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "moderation_disabled_reason"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "moderation_disabled_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "designs" DROP COLUMN IF EXISTS "disabled_reason"`,
    );
    await queryRunner.query(
      `ALTER TABLE "designs" DROP COLUMN IF EXISTS "disabled_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "disabled_reason"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "disabled_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_organizations_suspended_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "suspended_reason"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "suspended_at"`,
    );
  }
}
