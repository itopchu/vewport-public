import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Shorten the FREE plan's complimentary period from 3 months to 1 month for
 * ALL orgs — new AND existing (QA-10).
 *
 * `FREE_PERIOD_MONTHS` (organizations.service.ts) already drives every NEW or
 * downgraded org's window, so newly-created/cancelled orgs need no migration.
 * But `free_expires_at` is a STORED, nullable `timestamptz` column on
 * `organizations`, and existing FREE orgs already carry a value stamped under
 * the old 3-month rule — those rows would keep their longer window unless we
 * rewrite them here.
 *
 * `up()` recomputes `free_expires_at = created_at + INTERVAL '1 month'` for
 * every org that is currently on the FREE plan AND already has a stored value
 * (rows with NULL are left NULL — `resolveFreeExpiresAt` derives those lazily
 * from `created_at + FREE_PERIOD_MONTHS`, which is now 1 month, so they need no
 * write). Paid plans are untouched (their `free_expires_at` is irrelevant /
 * NULL and is re-evaluated only if they ever drop back to FREE).
 *
 * There is no org-level sample flag (`is_sample` lives on CONTENT rows, not on
 * `organizations`), so there are no sample orgs to exclude.
 *
 * ⚠ Applying this immediately locks any existing FREE org whose
 * `created_at + 1 month` is already in the past (playback locks; content is
 * preserved; upgrading instantly unlocks).
 *
 * `down()` restores the prior 3-month window (`created_at + INTERVAL '3 months'`)
 * for the same population, so the migration is reversible.
 */
export class ShortenFreePeriodToOneMonth1721500000000
  implements MigrationInterface
{
  name = 'ShortenFreePeriodToOneMonth1721500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "organizations"
         SET "free_expires_at" = "createdAt" + INTERVAL '1 month'
       WHERE "plan" = 'free'
         AND "free_expires_at" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "organizations"
         SET "free_expires_at" = "createdAt" + INTERVAL '3 months'
       WHERE "plan" = 'free'
         AND "free_expires_at" IS NOT NULL`,
    );
  }
}
