import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Enforce per-client ownership of designs: promote
 * `designs.created_by_id` from nullable to NOT NULL after backfilling
 * orphaned rows.
 *
 * Phase 4b of the per-client-ownership overhaul. Inside an org, a
 * design is now private to the user who created it; SUPER_ADMIN
 * bypasses the filter for regulatory access. Mirrors Phase 4a's
 * MediaAssetOwnerNotNull migration (1716800000000) — same three-step
 * backfill, same covering-index strategy, same idempotent re-run
 * behaviour. See `project_per_client_ownership_overhaul.md`.
 */
export class DesignOwnerNotNull1716900000000 implements MigrationInterface {
  name = 'DesignOwnerNotNull1716900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Step 1: backfill NULLs from the org-owner membership.
    await queryRunner.query(`
      UPDATE "designs" d
         SET "created_by_id" = sub.user_id
        FROM (
          SELECT DISTINCT ON (om.organization_id)
                 om.organization_id,
                 om.user_id
            FROM "memberships" om
           WHERE om.role = 'owner'
        ORDER BY om.organization_id, om.created_at ASC
        ) sub
       WHERE d."created_by_id" IS NULL
         AND d."organization_id" = sub.organization_id
    `);

    // Step 2: backfill from any remaining org membership.
    await queryRunner.query(`
      UPDATE "designs" d
         SET "created_by_id" = sub.user_id
        FROM (
          SELECT DISTINCT ON (om.organization_id)
                 om.organization_id,
                 om.user_id
            FROM "memberships" om
        ORDER BY om.organization_id, om.created_at ASC
        ) sub
       WHERE d."created_by_id" IS NULL
         AND d."organization_id" = sub.organization_id
    `);

    // Step 3: report and drop ghosts so the NOT NULL ALTER succeeds.
    const orphansRaw: unknown = await queryRunner.query(
      `SELECT COUNT(*)::text AS count FROM "designs" WHERE "created_by_id" IS NULL`,
    );
    const orphans = orphansRaw as Array<{ count: string }>;
    const orphanCount = Number(orphans[0]?.count ?? '0');
    if (orphanCount > 0) {
      // eslint-disable-next-line no-console
      console.warn(
        '[DesignOwnerNotNull1716900000000] Dropping ' + orphanCount +
          ' orphaned designs rows (no org member to assign ownership to).',
      );
      await queryRunner.query(
        `DELETE FROM "designs" WHERE "created_by_id" IS NULL`,
      );
    }

    await queryRunner.query(
      `ALTER TABLE "designs" ALTER COLUMN "created_by_id" SET NOT NULL`,
    );

    // Covering index for the new per-user list path (the default surface
    // every dashboard load hits).
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_designs_org_creator_created_at"
         ON "designs" ("organization_id", "created_by_id", "created_at" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_designs_org_creator_created_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "designs" ALTER COLUMN "created_by_id" DROP NOT NULL`,
    );
  }
}
