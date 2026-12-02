import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sweep-serving indexes (docs/PERFORMANCE_PLAN.md Phase 3.5).
 *
 * Every existing index on `screens` leads with `organization_id`, but two
 * periodic sweeps filter WITHOUT an org:
 *
 *  - the 60s ScheduleTickerService enumeration
 *    (`WHERE status IN ('online','pairing')`), and
 *  - the 30s offline-grace flip
 *    (`UPDATE screens SET status='offline'
 *      WHERE status='online' AND last_seen_at < :cutoff`).
 *
 * Both currently seq-scan the whole table on every tick. A composite
 * `(status, last_seen_at)` index serves both: the ticker uses the leading
 * `status` column alone; the grace flip narrows on both columns.
 *
 * `referrals` only has indexes on `referrer_org_id` and `code`, while the
 * hourly reward sweep filters `status = 'pending'`. Terminal rows
 * (`rewarded` / `void`) are never deleted, so a PARTIAL index on the pending
 * predicate stays tiny regardless of table growth. `referrals.status` is a
 * plain varchar (deliberately not a PG enum — see the Referral entity), so
 * the predicate is a string literal. The table is currently empty in prod;
 * backfill cost is nil.
 *
 * Both operations are additive and idempotent (`IF NOT EXISTS`), matching
 * sibling-migration style; `down` drops exactly what `up` created.
 */
export class AddSweepServingIndexes1723700000000 implements MigrationInterface {
  name = 'AddSweepServingIndexes1723700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_screens_status_last_seen"
      ON "screens" ("status", "last_seen_at")
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_referrals_status_pending"
      ON "referrals" ("status")
      WHERE "status" = 'pending'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_referrals_status_pending"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_screens_status_last_seen"`);
  }
}
