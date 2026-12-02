import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * P1c managed-auth — the `data_sources` registry. A saved data source lets a
 * table/chart widget read an AUTHENTICATED endpoint by referencing the source's
 * id (`DataSourceConfig.dataSourceId`) instead of an inline URL: the widget
 * proxy resolves the saved source server-side and injects the DECRYPTED auth
 * header, so the secret never rides on a widget config serialized to a player.
 *
 * The secret (bearer token / header value) is stored ENCRYPTED at rest
 * (`secret_ciphertext`, AES-256-GCM via SecretCipher — same posture as
 * `stream_connections`); `secret_hint` is a non-sensitive masked preview.
 *
 * Additive, idempotent, reversible.
 */
export class AddDataSources1720600000000 implements MigrationInterface {
  name = 'AddDataSources1720600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "data_sources" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "created_by_user_id" uuid,
        "name" varchar(255) NOT NULL,
        "kind" varchar(16) NOT NULL,
        "url" varchar(2048) NOT NULL,
        "rows_path" varchar(256),
        "fields" jsonb,
        "has_header" boolean NOT NULL DEFAULT true,
        "max_rows" integer NOT NULL DEFAULT 100,
        "auth_type" varchar(16) NOT NULL DEFAULT 'none',
        "auth_header_name" varchar(128),
        "secret_ciphertext" text,
        "secret_hint" varchar(64),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "FK_data_sources_org" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_data_sources_org_created" ` +
        `ON "data_sources" ("organization_id", "created_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_data_sources_org_created"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "data_sources"`);
  }
}
