import { MigrationInterface, QueryRunner } from 'typeorm';

export class EmailVerificationColumns1713600000000 implements MigrationInterface {
  name = 'EmailVerificationColumns1713600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
      ADD COLUMN "email_verification_token_hash" character varying(128)
    `);

    await queryRunner.query(`
      ALTER TABLE "users"
      ADD COLUMN "email_verification_expires_at" TIMESTAMP WITH TIME ZONE
    `);

    // Partial unique index: only rows with a live token need to be unique;
    // NULLs (the steady state for verified or never-issued users) don't collide.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_users_email_verification_token_hash"
      ON "users" ("email_verification_token_hash")
      WHERE "email_verification_token_hash" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."UQ_users_email_verification_token_hash"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN "email_verification_expires_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN "email_verification_token_hash"`,
    );
  }
}
