import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Platform-admin identity: a SEPARATE credential store + session store from
 * the tenant `users`/`refresh_tokens`, backing the hardened admin.vewport.com
 * console. Additive only — no existing table is touched. The tenant
 * `users.system_role` column is left in place but is no longer the admin
 * access mechanism (the admin console authenticates against `admin_users`).
 */
export class CreateAdminIdentity1721800000000 implements MigrationInterface {
  name = 'CreateAdminIdentity1721800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "admin_users" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "email" character varying(255) NOT NULL,
        "password_hash" character varying(255) NOT NULL,
        "display_name" character varying(120) NOT NULL,
        "is_active" boolean NOT NULL DEFAULT true,
        "totp_secret" character varying(64),
        "totp_enabled" boolean NOT NULL DEFAULT false,
        "totp_recovery_codes" jsonb,
        "token_version" integer NOT NULL DEFAULT 0,
        "last_login_at" TIMESTAMP WITH TIME ZONE,
        "failed_login_count" integer NOT NULL DEFAULT 0,
        "locked_until" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_admin_users" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_admin_users_email" UNIQUE ("email")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_admin_users_email" ON "admin_users" ("email")`,
    );

    await queryRunner.query(`
      CREATE TABLE "admin_refresh_tokens" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "admin_user_id" uuid NOT NULL,
        "token_hash" character varying(128) NOT NULL,
        "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "revoked_at" TIMESTAMP WITH TIME ZONE,
        "replaced_by_id" uuid,
        "user_agent" character varying(512),
        "ip_address" character varying(64),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_admin_refresh_tokens_token_hash" UNIQUE ("token_hash"),
        CONSTRAINT "PK_admin_refresh_tokens" PRIMARY KEY ("id"),
        CONSTRAINT "FK_admin_refresh_tokens_admin_user"
          FOREIGN KEY ("admin_user_id") REFERENCES "admin_users" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_admin_refresh_tokens_admin_user_id" ON "admin_refresh_tokens" ("admin_user_id")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_admin_refresh_tokens_token_hash" ON "admin_refresh_tokens" ("token_hash")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "admin_refresh_tokens"`);
    await queryRunner.query(`DROP TABLE "admin_users"`);
  }
}
