import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `password_history` — retired bcrypt digests, so a password-set path can
 * refuse a password the account recently used.
 *
 * Purely additive: a new table, no existing column touched. Every pre-existing
 * user starts with zero history rows, which means the reuse check can only
 * compare against the CURRENT password until they next change it — existing
 * behaviour degrades to "cannot re-set the password you already have", never
 * to a lockout.
 *
 * `password_hash` is varchar(255) to mirror `users.password_hash` exactly (the
 * same bcrypt digest at the same cost factor); it never holds plaintext.
 *
 * The FK is ON DELETE CASCADE so a hard user delete drops the history with it.
 * Account *anonymisation* tombstones the user row rather than deleting it, so
 * that path purges these rows explicitly instead of relying on the cascade.
 *
 * Reversible via down() — dropping the table restores the prior schema exactly.
 */
export class CreatePasswordHistory1723300000000 implements MigrationInterface {
  name = 'CreatePasswordHistory1723300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "password_history" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "password_hash" character varying(255) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_password_history_id" PRIMARY KEY ("id")
      )
    `);

    // Every read is "the newest N rows for this user" — a composite index on
    // (user_id, created_at DESC) serves both the lookup and the prune ordering
    // without a sort.
    await queryRunner.query(
      `CREATE INDEX "IDX_password_history_user_id" ON "password_history" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_password_history_user_created" ON "password_history" ("user_id", "created_at" DESC)`,
    );

    await queryRunner.query(`
      ALTER TABLE "password_history"
      ADD CONSTRAINT "FK_password_history_user"
      FOREIGN KEY ("user_id") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE NO ACTION
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "password_history" DROP CONSTRAINT "FK_password_history_user"`,
    );
    await queryRunner.query(`DROP INDEX "IDX_password_history_user_created"`);
    await queryRunner.query(`DROP INDEX "IDX_password_history_user_id"`);
    await queryRunner.query(`DROP TABLE "password_history"`);
  }
}
