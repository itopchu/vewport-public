import { MigrationInterface, QueryRunner } from 'typeorm';
import { SecretCipher } from '../common/crypto/secret-cipher.service';
import {
  needsTotpSeal,
  requireMigrationCipher,
} from './helpers/encrypt-totp-secrets-helpers';

// The two tables carrying an RFC-6238 seed — tenant and platform identities.
// NOTE: this file must export ONLY the migration class — TypeORM instantiates
// every export matched by the `migrations/*` glob as a migration, so the
// helpers live in ./helpers/ (outside the single-level glob).
const TOTP_TABLES = ['users', 'admin_users'] as const;

/**
 * ADR 164 deferred finding: TOTP seeds were stored PLAINTEXT at rest in both
 * `users.totp_secret` and `admin_users.totp_secret`. Widens each column
 * varchar(64) → text (the AES-256-GCM `v1:iv:tag:ct` envelope outgrows 64
 * chars) and backfill-encrypts every existing plaintext seed with the
 * runtime's SecretCipher (key = sha256(STREAM_SECRET_ENC_KEY)).
 *
 * Key rule: the key is required ONLY when plaintext rows exist — a fresh
 * install (or an instance with no 2FA users) migrates clean without it; a box
 * WITH plaintext seeds refuses to run until the operator sets the key, so the
 * finding can never be "fixed" by silently leaving rows unencrypted.
 *
 * Idempotent (re-run seals 0 rows) and reversible: `down` decrypts `v1:` rows
 * back to plaintext (same key rule) and narrows the columns to varchar(64).
 * Runs inside the standard migration transaction.
 */
export class EncryptTotpSecretsAtRest1723800000000 implements MigrationInterface {
  name = 'EncryptTotpSecretsAtRest1723800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of TOTP_TABLES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ALTER COLUMN "totp_secret" TYPE text`,
      );
    }

    // Lazily constructed: only a database that actually holds plaintext seeds
    // demands the key.
    let cipher: SecretCipher | null = null;
    for (const table of TOTP_TABLES) {
      const rows: Array<{ id: string; totp_secret: string | null }> =
        await queryRunner.query(
          `SELECT "id", "totp_secret" FROM "${table}" ` +
            `WHERE "totp_secret" IS NOT NULL AND "totp_secret" NOT LIKE 'v1:%'`,
        );
      for (const row of rows) {
        if (!needsTotpSeal(row.totp_secret)) {
          continue;
        }
        cipher = cipher ?? requireMigrationCipher();
        await queryRunner.query(
          `UPDATE "${table}" SET "totp_secret" = $1 WHERE "id" = $2`,
          [cipher.encrypt(row.totp_secret), row.id],
        );
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Decrypt sealed rows back to plaintext FIRST — the varchar(64) narrowing
    // below would fail on the longer envelopes otherwise.
    let cipher: SecretCipher | null = null;
    for (const table of TOTP_TABLES) {
      const rows: Array<{ id: string; totp_secret: string }> =
        await queryRunner.query(
          `SELECT "id", "totp_secret" FROM "${table}" ` +
            `WHERE "totp_secret" LIKE 'v1:%'`,
        );
      for (const row of rows) {
        cipher = cipher ?? requireMigrationCipher();
        await queryRunner.query(
          `UPDATE "${table}" SET "totp_secret" = $1 WHERE "id" = $2`,
          [cipher.decrypt(row.totp_secret), row.id],
        );
      }
    }
    for (const table of TOTP_TABLES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ALTER COLUMN "totp_secret" TYPE character varying(64)`,
      );
    }
  }
}
