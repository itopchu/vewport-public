import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Global operator fonts (ADR 185 — the deferred ADR 179 "promote org font to
 * global").
 *
 * `media_assets.is_global` (boolean, NOT NULL, default false): a platform
 * SUPER_ADMIN can PROMOTE an org's uploaded FONT to global, making it available
 * to EVERY org's designer picker and player config — like the curated Google
 * families, but an operator-uploaded, self-hosted file. Modeled on the
 * `is_system` flag of `design_templates` (a global row is visible cross-tenant),
 * but WITHOUT the template's nullable-`organization_id`: `media_assets.
 * organization_id` is NOT NULL and load-bearing (FK CASCADE + composite
 * indexes), so a promoted font KEEPS its source org for provenance and only
 * flips this flag. Writing `is_global` is admin-only; the sole cross-tenant READ
 * is `FontsService.listOrgFonts`'s deliberate OR-union (SECURITY.md I-37).
 *
 * A partial index keeps the union's global arm cheap — the global set is tiny,
 * and this avoids touching the existing per-org composite indexes.
 *
 * Pure additive + reversible: every existing row is `false` (no global fonts),
 * so this is a behaviour-neutral deploy; the down-migration drops the column
 * (any promoted font simply reverts to a per-org font).
 */
export class AddMediaAssetIsGlobal1724600000000 implements MigrationInterface {
  name = 'AddMediaAssetIsGlobal1724600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "is_global" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_media_assets_global_font" ON "media_assets" ("media_type", "status") WHERE "is_global" = true`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_media_assets_global_font"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "is_global"`,
    );
  }
}
