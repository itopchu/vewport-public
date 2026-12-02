import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds optional TOTP two-factor auth columns to users.
 *
 * Pure additive: `totp_enabled` defaults false and the secret/recovery
 * columns are nullable, so every existing account is unaffected and
 * login behaviour is unchanged until a user opts in. Reversible.
 */
export class AddUserTotp1715870000000 implements MigrationInterface {
  name = 'AddUserTotp1715870000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "totp_secret" character varying(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "totp_enabled" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "totp_recovery_codes" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN "totp_recovery_codes"`,
    );
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "totp_enabled"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "totp_secret"`);
  }
}
