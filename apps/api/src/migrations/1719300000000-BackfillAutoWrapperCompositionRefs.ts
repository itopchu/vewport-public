import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Backfill `composition_design_refs` for auto-wrapper compositions.
 *
 * `CompositionsService.findOrCreateAutoForDesign` originally persisted a
 * single-placement `isAuto` wrapper via a bare `repository.save`, bypassing
 * the reverse-index maintenance (`syncCompositionRefs`) that every
 * `savePlacements` runs. As a result, auto-wrappers created AFTER the
 * `1717900000000` ref-table backfill ran (but before the transactional fix
 * that now writes the ref alongside the wrapper) have NO
 * `composition_design_refs` row — so editing the wrapped Design never fans
 * out to the screens that show it through that wrapper
 * (`Screens.notifyDesignUpdatedViaCompositions` walks exactly that index).
 *
 * This migration inserts the missing rows for every `isAuto` composition,
 * reading the `designId` straight out of its single placement. It mirrors
 * the backfill in `1717900000000-CreateCompositionRefTables`:
 *  - DISTINCT + `ON CONFLICT DO NOTHING` makes it idempotent and a no-op for
 *    wrappers already indexed by the original backfill / the new code path;
 *  - the EXISTS guard skips a ref whose Design was since deleted (the FK
 *    would otherwise abort the whole migration);
 *  - the uuid-shape regex guard skips any malformed jsonb.
 *
 * Reversible: `down()` deletes the auto-wrapper ref rows it could have
 * inserted (those whose composition `is_auto = true`), leaving the
 * non-auto refs maintained by `savePlacements` untouched.
 */
export class BackfillAutoWrapperCompositionRefs1719300000000
  implements MigrationInterface
{
  name = 'BackfillAutoWrapperCompositionRefs1719300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "composition_design_refs" ("composition_id", "design_id")
      SELECT DISTINCT c."id", (elem->'content'->>'designId')::uuid
      FROM "compositions" c
      CROSS JOIN LATERAL jsonb_array_elements(c."placements") AS elem
      WHERE c."is_auto" = true
        AND elem->'content'->>'kind' = 'design'
        AND elem->'content'->>'designId' ~ '^[0-9a-fA-F-]{36}$'
        AND EXISTS (
          SELECT 1 FROM "designs" d
          WHERE d."id" = (elem->'content'->>'designId')::uuid
        )
      ON CONFLICT DO NOTHING`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "composition_design_refs" cdr
      USING "compositions" c
      WHERE c."id" = cdr."composition_id"
        AND c."is_auto" = true`);
  }
}
