import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 6a — Composition reverse-dependency index.
 *
 * Materialized many-to-many tables that answer "which compositions
 * reference this Design / MediaAsset?" in O(log n) on edit, so a Design
 * or Media mutation can fan out live updates to every composition (and
 * thence every playlist + screen) that places it. The forward direction
 * (composition → its designs/media) lives in `compositions.placements`
 * (a bounded ≤16 jsonb array); these tables are the REVERSE index,
 * recomputed inside the same transaction as every `savePlacements`.
 *
 * Both rows cascade-delete with either side, so the index can never
 * dangle: deleting a Design removes its ref rows; deleting a Composition
 * removes all of its. Composite PK = the pair (idempotent re-inserts);
 * a secondary index on the referenced id drives the reverse lookup.
 *
 * `up()` also BACKFILLS from existing placements jsonb, filtered to refs
 * whose target still exists (a placement pointing at a since-deleted
 * design is simply skipped — the FK would reject it anyway). Reversible:
 * `down()` drops both tables.
 */
export class CreateCompositionRefTables1717900000000
  implements MigrationInterface
{
  name = 'CreateCompositionRefTables1717900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "composition_design_refs" (
        "composition_id" uuid NOT NULL,
        "design_id" uuid NOT NULL,
        CONSTRAINT "PK_composition_design_refs" PRIMARY KEY ("composition_id", "design_id"),
        CONSTRAINT "FK_cdr_composition" FOREIGN KEY ("composition_id") REFERENCES "compositions" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_cdr_design" FOREIGN KEY ("design_id") REFERENCES "designs" ("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_cdr_design_id" ON "composition_design_refs" ("design_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "composition_media_refs" (
        "composition_id" uuid NOT NULL,
        "media_asset_id" uuid NOT NULL,
        CONSTRAINT "PK_composition_media_refs" PRIMARY KEY ("composition_id", "media_asset_id"),
        CONSTRAINT "FK_cmr_composition" FOREIGN KEY ("composition_id") REFERENCES "compositions" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_cmr_media" FOREIGN KEY ("media_asset_id") REFERENCES "media_assets" ("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_cmr_media_asset_id" ON "composition_media_refs" ("media_asset_id")`,
    );

    // Backfill design refs from existing placements jsonb (kind='design').
    // DISTINCT + ON CONFLICT guards duplicate placements of the same design;
    // the EXISTS guard skips refs whose design was since deleted (the FK
    // would otherwise abort the whole migration).
    await queryRunner.query(`
      INSERT INTO "composition_design_refs" ("composition_id", "design_id")
      SELECT DISTINCT c."id", (elem->'content'->>'designId')::uuid
      FROM "compositions" c
      CROSS JOIN LATERAL jsonb_array_elements(c."placements") AS elem
      WHERE elem->'content'->>'kind' = 'design'
        AND elem->'content'->>'designId' ~ '^[0-9a-fA-F-]{36}$'
        AND EXISTS (SELECT 1 FROM "designs" d WHERE d."id" = (elem->'content'->>'designId')::uuid)
      ON CONFLICT DO NOTHING`);

    // Backfill media refs (kind='media').
    await queryRunner.query(`
      INSERT INTO "composition_media_refs" ("composition_id", "media_asset_id")
      SELECT DISTINCT c."id", (elem->'content'->>'mediaAssetId')::uuid
      FROM "compositions" c
      CROSS JOIN LATERAL jsonb_array_elements(c."placements") AS elem
      WHERE elem->'content'->>'kind' = 'media'
        AND elem->'content'->>'mediaAssetId' ~ '^[0-9a-fA-F-]{36}$'
        AND EXISTS (SELECT 1 FROM "media_assets" m WHERE m."id" = (elem->'content'->>'mediaAssetId')::uuid)
      ON CONFLICT DO NOTHING`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "composition_media_refs"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "composition_design_refs"`);
  }
}
