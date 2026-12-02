import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Account self-deletion (GDPR erasure). A user that deletes their account is
 * NOT hard-deleted — `created_by_user_id` foreign keys on `api_keys` (NO
 * ACTION) and `playlists` (RESTRICT) would block the row removal, and audit /
 * referral history must survive. Instead the row is anonymised in place and
 * stamped with `deleted_at`; this column is the tombstone the auth layer
 * checks to lock the account out immediately (JwtStrategy.validate + login).
 *
 * Pure additive: nullable, no default, so every existing user reads as
 * `deleted_at = NULL` (active) and behaviour is unchanged. The partial index
 * keeps the common "active users only" lookups off the tombstoned rows.
 */
export class AddUserDeletedAt1720000000000 implements MigrationInterface {
  name = 'AddUserDeletedAt1720000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "deleted_at" timestamptz`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_users_deleted_at" ` +
        `ON "users" ("deleted_at") WHERE "deleted_at" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_users_deleted_at"`);
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "deleted_at"`,
    );
  }
}
