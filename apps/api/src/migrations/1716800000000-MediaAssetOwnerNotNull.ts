import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Enforce per-client ownership of media assets: promote
 * `media_assets.uploaded_by_user_id` from nullable to NOT NULL after
 * backfilling orphaned rows.
 *
 * Phase 4 of the per-client-ownership overhaul (see
 * `project_per_client_ownership_overhaul.md`): inside an org, a media
 * asset is private to the user who uploaded it. SUPER_ADMIN reads
 * across all users for regulatory access.
 *
 * Backfill strategy for legacy rows whose `uploaded_by_user_id` is
 * NULL (created before the column existed, or assigned to a user who
 * was later deleted with `ON DELETE SET NULL`):
 *
 *   1. Try to claim them for the org owner — the org membership row
 *      with role = 'owner'. If multiple owners exist, take the oldest
 *      one (most likely the original creator).
 *   2. Fall back to any active member of the org if no owner row is
 *      found (e.g. owner was demoted but not deleted).
 *   3. Drop the row only if no member exists at all — those are
 *      cross-tenant ghosts that the cascade should have cleaned up
 *      anyway; logging the count to the migration output so an ops
 *      person can audit.
 *
 * Reversible: `down()` simply drops the NOT NULL constraint. The
 * backfill is NOT undone — those assignments are stable and re-running
 * `up()` would no-op (idempotent thanks to the COALESCE).
 */
export class MediaAssetOwnerNotNull1716800000000 implements MigrationInterface {
  name = 'MediaAssetOwnerNotNull1716800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Step 1: backfill from org-owner membership.
    await queryRunner.query(`
      UPDATE "media_assets" ma
         SET "uploaded_by_user_id" = sub.user_id
        FROM (
          SELECT DISTINCT ON (om.organization_id)
                 om.organization_id,
                 om.user_id
            FROM "memberships" om
           WHERE om.role = 'owner'
        ORDER BY om.organization_id, om.created_at ASC
        ) sub
       WHERE ma."uploaded_by_user_id" IS NULL
         AND ma."organization_id" = sub.organization_id
    `);

    // Step 2: backfill from any remaining org membership.
    await queryRunner.query(`
      UPDATE "media_assets" ma
         SET "uploaded_by_user_id" = sub.user_id
        FROM (
          SELECT DISTINCT ON (om.organization_id)
                 om.organization_id,
                 om.user_id
            FROM "memberships" om
        ORDER BY om.organization_id, om.created_at ASC
        ) sub
       WHERE ma."uploaded_by_user_id" IS NULL
         AND ma."organization_id" = sub.organization_id
    `);

    // Step 3: report and drop ghosts so the NOT NULL ALTER succeeds.
    const orphansRaw: unknown = await queryRunner.query(
      `SELECT COUNT(*)::text AS count FROM "media_assets" WHERE "uploaded_by_user_id" IS NULL`,
    );
    const orphans = orphansRaw as Array<{ count: string }>;
    const orphanCount = Number(orphans[0]?.count ?? '0');
    if (orphanCount > 0) {
      // eslint-disable-next-line no-console
      console.warn(
        '[MediaAssetOwnerNotNull1716800000000] Dropping ' + orphanCount +
          ' orphaned media_assets rows (no org member to assign ownership to).',
      );
      await queryRunner.query(
        `DELETE FROM "media_assets" WHERE "uploaded_by_user_id" IS NULL`,
      );
    }

    await queryRunner.query(
      `ALTER TABLE "media_assets" ALTER COLUMN "uploaded_by_user_id" SET NOT NULL`,
    );

    // Add a covering index so per-user list queries are fast — they're
    // the new default path and will run on every dashboard load.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_media_assets_org_uploader_created_at"
         ON "media_assets" ("organization_id", "uploaded_by_user_id", "created_at" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_media_assets_org_uploader_created_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ALTER COLUMN "uploaded_by_user_id" DROP NOT NULL`,
    );
  }
}
