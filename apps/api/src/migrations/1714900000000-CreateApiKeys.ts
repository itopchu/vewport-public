import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 6 Track M0 — API keys primitive consumed by Odoo + WordPress
 * integrations (and any future third-party app).
 *
 * Notes:
 *  - `key_hash` stores the SHA-256 hex digest of the full key. The plaintext
 *    key is returned exactly once on creation and is never retrievable after.
 *  - `prefix` is the first 12 chars of the full key (e.g. `sc_live_Xk3f`). It
 *    is shown in the UI + audit logs so users can identify a key without
 *    ever re-exposing the secret half.
 *  - `scopes` is reserved for Phase 6.1 fine-grained auth. In 6.0 every key
 *    implicitly grants read access to its org. Empty array = default.
 *  - The partial index on active keys is the hot path (list active keys for
 *    an org), so it keeps the btree small by excluding revoked rows.
 */
export class CreateApiKeys1714900000000 implements MigrationInterface {
  name = 'CreateApiKeys1714900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "api_keys" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "name" character varying(128) NOT NULL,
        "key_hash" character varying(128) NOT NULL,
        "prefix" character varying(16) NOT NULL,
        "scopes" text[] NOT NULL DEFAULT '{}'::text[],
        "last_used_at" TIMESTAMP WITH TIME ZONE NULL,
        "revoked_at" TIMESTAMP WITH TIME ZONE NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "created_by_user_id" uuid NOT NULL,
        CONSTRAINT "PK_api_keys" PRIMARY KEY ("id"),
        CONSTRAINT "FK_api_keys_org" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_api_keys_user" FOREIGN KEY ("created_by_user_id")
          REFERENCES "users"("id")
      )
    `);

    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_api_keys_keyhash" ON "api_keys" ("key_hash")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_api_keys_org" ON "api_keys" ("organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_api_keys_active" ON "api_keys" ("organization_id") WHERE "revoked_at" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_api_keys_active"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_api_keys_org"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."UQ_api_keys_keyhash"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "api_keys"`);
  }
}
