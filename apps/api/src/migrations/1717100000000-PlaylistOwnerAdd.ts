import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Add per-client ownership to the `playlists` table: a brand-new
 * `created_by_user_id uuid` column backfilled the same way as the
 * Phase 4a media-asset migration, then promoted to NOT NULL.
 *
 * Phase 4b of the per-client-ownership overhaul. Inside an org, a
 * playlist is now private to the user who created it; SUPER_ADMIN
 * bypasses the filter for regulatory access.
 *
 * Backfill strategy (mirrors Phase 4a's 3-step approach):
 *   1. Org-owner membership wins.
 *   2. Any remaining membership picks up the rest.
 *   3. Drop ghost rows (no org member at all) so the NOT NULL ALTER
 *      can succeed — surfaced in the migration log.
 */
export class PlaylistOwnerAdd1717100000000 implements MigrationInterface {
  name = 'PlaylistOwnerAdd1717100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Add the column nullable first so the backfill UPDATE can run
    // without a chicken-and-egg NOT NULL violation.
    await queryRunner.query(
      `ALTER TABLE "playlists" ADD COLUMN IF NOT EXISTS "created_by_user_id" uuid`,
    );

    // Step 1: backfill from the org-owner membership.
    await queryRunner.query(`
      UPDATE "playlists" p
         SET "created_by_user_id" = sub.user_id
        FROM (
          SELECT DISTINCT ON (om.organization_id)
                 om.organization_id,
                 om.user_id
            FROM "memberships" om
           WHERE om.role = 'owner'
        ORDER BY om.organization_id, om.created_at ASC
        ) sub
       WHERE p."created_by_user_id" IS NULL
         AND p."organization_id" = sub.organization_id
    `);

    // Step 2: backfill from any remaining org membership.
    await queryRunner.query(`
      UPDATE "playlists" p
         SET "created_by_user_id" = sub.user_id
        FROM (
          SELECT DISTINCT ON (om.organization_id)
                 om.organization_id,
                 om.user_id
            FROM "memberships" om
        ORDER BY om.organization_id, om.created_at ASC
        ) sub
       WHERE p."created_by_user_id" IS NULL
         AND p."organization_id" = sub.organization_id
    `);

    // Step 3: drop ghosts so the NOT NULL ALTER succeeds.
    const orphansRaw: unknown = await queryRunner.query(
      `SELECT COUNT(*)::text AS count FROM "playlists" WHERE "created_by_user_id" IS NULL`,
    );
    const orphans = orphansRaw as Array<{ count: string }>;
    const orphanCount = Number(orphans[0]?.count ?? '0');
    if (orphanCount > 0) {
      // eslint-disable-next-line no-console
      console.warn(
        '[PlaylistOwnerAdd1717100000000] Dropping ' + orphanCount +
          ' orphaned playlists rows (no org member to assign ownership to).',
      );
      await queryRunner.query(
        `DELETE FROM "playlists" WHERE "created_by_user_id" IS NULL`,
      );
    }

    await queryRunner.query(
      `ALTER TABLE "playlists" ALTER COLUMN "created_by_user_id" SET NOT NULL`,
    );

    // FK to users — ON DELETE RESTRICT so deleting a user doesn't
    // silently strip their playlists' provenance. Operator must
    // explicitly reassign or delete first.
    await queryRunner.query(
      `ALTER TABLE "playlists"
         ADD CONSTRAINT "FK_playlists_created_by_user_id"
         FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")
         ON DELETE RESTRICT`,
    );

    // Covering index for the per-user list path (default surface
    // every dashboard load hits). Note: the existing
    // IDX_playlists_org_updated_at index already covers the listing
    // sort key (updated_at DESC), so this is purely the
    // (org, creator) filter accelerator.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_playlists_org_creator_updated_at"
         ON "playlists" ("organization_id", "created_by_user_id", "updated_at" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_playlists_org_creator_updated_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "playlists" DROP CONSTRAINT IF EXISTS "FK_playlists_created_by_user_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "playlists" DROP COLUMN IF EXISTS "created_by_user_id"`,
    );
  }
}
