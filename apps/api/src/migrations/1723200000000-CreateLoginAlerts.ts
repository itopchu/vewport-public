import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * New-device / new-location sign-in alert — rate-limit ledger.
 *
 * Creates `login_alerts`: one row per (user, device-fingerprint) that has
 * already been warned about, so a user is emailed at most once per device per
 * cooldown window instead of on every sign-in. The fingerprint is a SHA-256 of
 * the coarse (browser, os, device-class, network-prefix) tuple — the table
 * holds NO user-agent strings and NO IP addresses.
 *
 * `uq_login_alerts_user_fingerprint` is what makes the send path safe under
 * concurrency: two simultaneous sign-ins from the same new device race to
 * insert, one wins, the loser's duplicate-key error suppresses its email.
 *
 * Purely additive — no existing table is touched, so the rollout changes
 * nothing until the first unrecognised sign-in. Fully reversible.
 */
export class CreateLoginAlerts1723200000000 implements MigrationInterface {
  name = 'CreateLoginAlerts1723200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "login_alerts" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "fingerprint" character varying(64) NOT NULL,
        "last_sent_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_login_alerts" PRIMARY KEY ("id"),
        CONSTRAINT "uq_login_alerts_user_fingerprint" UNIQUE ("user_id", "fingerprint"),
        CONSTRAINT "fk_login_alerts_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_login_alerts_user_id" ON "login_alerts" ("user_id")`,
    );
    // Backs the per-user 24h burst cap, which filters by last_sent_at.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_login_alerts_last_sent_at" ON "login_alerts" ("last_sent_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_login_alerts_last_sent_at"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_login_alerts_user_id"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "login_alerts"`);
  }
}
