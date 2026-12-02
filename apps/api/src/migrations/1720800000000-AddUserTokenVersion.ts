import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Access-token revocation. Refresh tokens were already revocable (the
 * `refresh_tokens` table + `revokeAllForUser`), but a stolen ACCESS token stayed
 * valid until its short TTL elapsed even after a password reset or 2FA-disable.
 *
 * `token_version` is a monotonic session generation embedded in every access
 * JWT and re-checked on each request; bumping it instantly invalidates every
 * outstanding access token for that account. Pure additive: NOT NULL DEFAULT 0,
 * so every existing row reads as generation 0 — and tokens minted before this
 * field existed carry no `tokenVersion` claim, which the JWT strategy treats as
 * 0, so the rollout never mass-logs-out live sessions.
 */
export class AddUserTokenVersion1720800000000 implements MigrationInterface {
  name = 'AddUserTokenVersion1720800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "token_version" integer NOT NULL DEFAULT 0`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "token_version"`,
    );
  }
}
