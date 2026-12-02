import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Add per-client ownership to the `screens` table.
 *
 * Phase 4b of the per-client-ownership overhaul. Inside an org, a
 * paired screen is now private to the user who issued the pairing
 * code the device consumed; SUPER_ADMIN bypasses for regulatory
 * access. Unlike the other Phase 4b tables, `created_by_user_id`
 * stays NULLABLE on screens because the model has a third state
 * the data model needs:
 *
 *   - `created_by_user_id IS NOT NULL` + `token_hash IS NOT NULL`
 *      → claimed by a specific user, device paired
 *   - `created_by_user_id IS NULL`     + `token_hash IS NULL`
 *      → unclaimed pool: visible to every member of the org, any
 *        member can issue a pairing code for it and the first
 *        device to consume the code claims it
 *
 * The release endpoint (POST /v1/screens/:id/release) explicitly
 * returns a claimed screen to the unclaimed pool by clearing both
 * `created_by_user_id` and `token_hash` so another client can
 * re-pair the same screen.
 *
 * Backfill: every screen that currently has a `token_hash` (paired)
 * is claimed for the org-owner membership. Unpaired screens stay in
 * the unclaimed pool (NULL).
 */
export class ScreenOwnerAdd1717200000000 implements MigrationInterface {
  name = 'ScreenOwnerAdd1717200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "created_by_user_id" uuid`,
    );

    // Backfill only paired screens — the unpaired pool stays NULL on
    // purpose (no one has claimed those yet).
    //
    // Step 1: org-owner membership wins.
    await queryRunner.query(`
      UPDATE "screens" s
         SET "created_by_user_id" = sub.user_id
        FROM (
          SELECT DISTINCT ON (om.organization_id)
                 om.organization_id,
                 om.user_id
            FROM "memberships" om
           WHERE om.role = 'owner'
        ORDER BY om.organization_id, om.created_at ASC
        ) sub
       WHERE s."created_by_user_id" IS NULL
         AND s."token_hash" IS NOT NULL
         AND s."organization_id" = sub.organization_id
    `);

    // Step 2: any remaining org member.
    await queryRunner.query(`
      UPDATE "screens" s
         SET "created_by_user_id" = sub.user_id
        FROM (
          SELECT DISTINCT ON (om.organization_id)
                 om.organization_id,
                 om.user_id
            FROM "memberships" om
        ORDER BY om.organization_id, om.created_at ASC
        ) sub
       WHERE s."created_by_user_id" IS NULL
         AND s."token_hash" IS NOT NULL
         AND s."organization_id" = sub.organization_id
    `);

    // Step 3: any paired screen still without an owner is a ghost —
    // the org has no members at all. Force the screen back into the
    // unclaimed pool (clear token + creator) so the next pairing
    // attempt can claim it cleanly. Log so an operator can audit.
    const stragglersRaw: unknown = await queryRunner.query(
      `SELECT COUNT(*)::text AS count
         FROM "screens"
        WHERE "created_by_user_id" IS NULL
          AND "token_hash" IS NOT NULL`,
    );
    const stragglers = stragglersRaw as Array<{ count: string }>;
    const stragglerCount = Number(stragglers[0]?.count ?? '0');
    if (stragglerCount > 0) {
      // eslint-disable-next-line no-console
      console.warn(
        '[ScreenOwnerAdd1717200000000] Returning ' + stragglerCount +
          ' paired screens with no org member to the unclaimed pool.',
      );
      await queryRunner.query(`
        UPDATE "screens"
           SET "token_hash" = NULL,
               "token_issued_at" = NULL
         WHERE "created_by_user_id" IS NULL
           AND "token_hash" IS NOT NULL
      `);
    }

    // FK to users — ON DELETE SET NULL so deleting a user returns
    // their screens to the unclaimed pool rather than orphaning them.
    await queryRunner.query(
      `ALTER TABLE "screens"
         ADD CONSTRAINT "FK_screens_created_by_user_id"
         FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")
         ON DELETE SET NULL`,
    );

    // Covering index for the per-user list path.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_screens_org_creator_created_at"
         ON "screens" ("organization_id", "created_by_user_id", "created_at" DESC)`,
    );

    // CHECK constraint: the forbidden state is "unclaimed but paired"
    // (creator NULL + token NOT NULL) — that'd mean a device holds a
    // token nobody owns. The other three combinations are all valid:
    //   - both NULL          → unclaimed pool (never paired)
    //   - creator + no token → claimed but unlocked (owner can
    //                          regenerate a fresh code)
    //   - creator + token    → claimed and currently paired
    await queryRunner.query(
      `ALTER TABLE "screens"
         ADD CONSTRAINT "CK_screens_no_token_without_owner"
         CHECK (NOT ("created_by_user_id" IS NULL AND "token_hash" IS NOT NULL))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" DROP CONSTRAINT IF EXISTS "CK_screens_no_token_without_owner"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_screens_org_creator_created_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP CONSTRAINT IF EXISTS "FK_screens_created_by_user_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "created_by_user_id"`,
    );
  }
}
