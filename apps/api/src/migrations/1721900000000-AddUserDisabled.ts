import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Global user ban: two additive nullable columns on `users` backing the
 * platform-staff "disable a user across ALL orgs" governance action.
 *
 * Additive only — no existing column is touched, and every pre-existing row
 * keeps `disabled_at`/`disabled_reason` NULL (= not banned), so behaviour is
 * byte-for-byte unchanged until a platform admin bans someone. The auth layer
 * (AuthService.login + JwtStrategy.validate) treats a non-NULL `disabled_at`
 * exactly like the existing `deleted_at` lockout. Reversible via down().
 */
export class AddUserDisabled1721900000000 implements MigrationInterface {
  name = 'AddUserDisabled1721900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "disabled_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "disabled_reason" character varying(1000)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "disabled_reason"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "disabled_at"`);
  }
}
