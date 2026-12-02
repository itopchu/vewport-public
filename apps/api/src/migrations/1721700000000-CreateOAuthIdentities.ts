import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Federated provider identities (R-002).
 *
 * Binds a local user to a provider's stable subject id so an OAuth sign-in is
 * matched by `(provider, subject_id)` — not by a mutable, possibly-unverified
 * email. Closes the email-only account-merge takeover vector: a returning
 * federated user is recognised by identity, and an email-only merge is allowed
 * only as an explicit link of a verified address. Rows cascade-delete with the
 * owning user.
 *
 * Reversible.
 */
export class CreateOAuthIdentities1721700000000 implements MigrationInterface {
  name = 'CreateOAuthIdentities1721700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "oauth_identities" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "provider" character varying(32) NOT NULL,
        "subject_id" character varying(255) NOT NULL,
        "email" character varying(320),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_oauth_identities" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_oauth_identities_provider_subject" UNIQUE ("provider", "subject_id"),
        CONSTRAINT "FK_oauth_identities_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);

    // One provider identity maps to exactly one local user; the per-user index
    // backs the cascade + "which providers are linked to this account" reads.
    await queryRunner.query(
      `CREATE INDEX "IDX_oauth_identities_user" ON "oauth_identities" ("user_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_oauth_identities_user"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "oauth_identities"`);
  }
}
