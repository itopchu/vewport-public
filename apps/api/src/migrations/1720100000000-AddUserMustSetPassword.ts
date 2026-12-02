import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Vewport never keeps "OAuth-only" accounts — every account must own a local
 * password (so email/password login, password-reset, 2FA-disable and account
 * deletion always work). A user created via a federated provider (Google /
 * Apple) is stamped `must_set_password = true` and gated to /set-password
 * until they choose one; the flag then flips to false.
 *
 * Pure additive: NOT NULL DEFAULT false, so every existing account (all of
 * which registered with email + password) reads as `false` and is unaffected.
 * The partial index keeps the "who still owes a password" lookup cheap without
 * bloating the overwhelmingly-false common set.
 */
export class AddUserMustSetPassword1720100000000 implements MigrationInterface {
  name = 'AddUserMustSetPassword1720100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "must_set_password" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_users_must_set_password" ` +
        `ON "users" ("must_set_password") WHERE "must_set_password"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_users_must_set_password"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "must_set_password"`,
    );
  }
}
