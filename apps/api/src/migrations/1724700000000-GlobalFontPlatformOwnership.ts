import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Global fonts own their bytes (ADR 186 — the P1 hardening of ADR 185).
 *
 * ADR 185 promoted a font by flipping `media_assets.is_global` on the SOURCE
 * org's row. That left a fleet-wide failure mode: `media_assets.organization_id`
 * AND `media_contents.organization_id` are both `ON DELETE CASCADE`, so deleting
 * the source org (account deletion drops solely-owned workspaces with
 * `DELETE FROM organizations`) silently removed the promoted font — and its
 * content blob — from EVERY org that had come to depend on it.
 *
 * The fix is ownership, not a guard: a promotion now COPIES the font into a
 * reserved, member-less PLATFORM organization (its own `media_contents` blob +
 * its own `media_assets` entry, `is_global = true`). The source org's row is
 * untouched and stays fully deletable; the global font's lifecycle is owned by
 * the platform alone. This migration lays the three pieces that requires:
 *
 *  1. `organizations.is_platform` — marks the reserved row so it is excluded
 *     from the admin org picker and the growth activation denominator (it is
 *     infrastructure, not a customer). A partial UNIQUE index guarantees there
 *     is at most ONE platform org, so {@link PLATFORM_ORG_ID} can be a constant.
 *  2. The reserved org row itself, at the fixed id the API compiles in. Inserted
 *     idempotently (`ON CONFLICT DO NOTHING`) so a re-run is a no-op.
 *  3. `media_assets.global_font_source` (jsonb, nullable) — the promotion
 *     provenance SNAPSHOT carried by the platform copy: source asset id, source
 *     org id, source org NAME, and the promote instant. A snapshot rather than
 *     FK columns precisely because the source org may later be deleted: an FK
 *     (`ON DELETE SET NULL`) would erase the provenance at exactly the moment it
 *     becomes interesting, and `ON DELETE CASCADE` would reintroduce the bug
 *     this ADR exists to remove. It doubles as the promote idempotency key
 *     (`global_font_source->>'assetId'`).
 *
 * NOT backfilled: bytes cannot be copied from SQL. Any pre-existing in-place
 * global row (`is_global = true` on a non-platform org) keeps working exactly as
 * it did under ADR 185 and is surfaced by the admin console as a LEGACY row with
 * a one-click "Secure" action — that action is just `promote()` again, which
 * performs the copy and clears the source flag. Prod is expected to have zero
 * such rows (the ADR 185 browser-verify demoted what it promoted).
 *
 * Reversible. `down()` deletes the platform org — which cascades away exactly
 * the platform-owned copies this feature created, restoring the pre-ADR-186
 * state (source rows and their `is_global` flags are never touched here).
 */
export class GlobalFontPlatformOwnership1724700000000
  implements MigrationInterface
{
  name = 'GlobalFontPlatformOwnership1724700000000';

  /**
   * The reserved platform organization id. MUST stay in lockstep with
   * `PLATFORM_ORG_ID` in `apps/api/src/common/platform-org.ts` — the constant
   * the runtime writes global-font copies to.
   */
  private static readonly PLATFORM_ORG_ID =
    '9f9f0000-0000-4000-8000-000000000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "is_platform" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_organizations_is_platform" ON "organizations" ("is_platform") WHERE "is_platform" = true`,
    );

    // The reserved org. No memberships, no users, no billing: nothing sweeps it
    // (the billing/dunning/retention sweeps all filter on a stamped timestamp
    // column, and every one of those is NULL here). `limits` is written with the
    // FREE plan's shape so any generic read finds well-formed JSON; nothing
    // enforces a quota against it because no request is ever org-scoped to it.
    await queryRunner.query(
      `INSERT INTO "organizations" ("id", "name", "slug", "plan", "settings", "limits", "is_platform")
       VALUES ($1, 'Vewport Platform', 'vewport-platform', 'free', '{}'::jsonb,
               '{"maxScreens":0,"maxStorage":0,"maxDesigns":0,"maxPreviewRecordings":0}'::jsonb,
               true)
       ON CONFLICT ("id") DO NOTHING`,
      [GlobalFontPlatformOwnership1724700000000.PLATFORM_ORG_ID],
    );

    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "global_font_source" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "global_font_source"`,
    );
    // Drop the platform-owned global-font copies, then the reserved org. The
    // entries go BEFORE the blobs on purpose: `media_assets.content_id` is
    // ON DELETE RESTRICT, so removing a referenced blob first would throw.
    // (Relying on the org delete's cascade would leave that ordering to the
    // FK-trigger firing order — explicit is correct.) Source-org fonts are
    // untouched. Storage objects are left to the blob GC sweep, which is what
    // reclaims them on a normal demote too.
    const platformOrgId =
      GlobalFontPlatformOwnership1724700000000.PLATFORM_ORG_ID;
    await queryRunner.query(
      `DELETE FROM "media_assets" WHERE "organization_id" = $1`,
      [platformOrgId],
    );
    await queryRunner.query(
      `DELETE FROM "media_contents" WHERE "organization_id" = $1`,
      [platformOrgId],
    );
    await queryRunner.query(`DELETE FROM "organizations" WHERE "id" = $1`, [
      platformOrgId,
    ]);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_organizations_is_platform"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "is_platform"`,
    );
  }
}
