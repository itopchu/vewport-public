import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the subscription-stop data-retention countdown columns to
 * organizations. `content_purge_at` is stamped (now + 90d) when a paid
 * subscription is fully cancelled; `content_purged_at` records that the
 * purge ran. Both nullable, pure additive — existing orgs are
 * unaffected (null = no pending purge). Reversible.
 */
export class AddOrgContentRetention1715880000000 implements MigrationInterface {
  name = 'AddOrgContentRetention1715880000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN "content_purge_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN "content_purged_at" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN "content_purged_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN "content_purge_at"`,
    );
  }
}
