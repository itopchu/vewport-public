import { MigrationInterface, QueryRunner } from 'typeorm';

export class InvitationsAndPendingUsers1713500000000 implements MigrationInterface {
  name = 'InvitationsAndPendingUsers1713500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "public"."invitation_status_enum" AS ENUM (
        'pending', 'accepted', 'revoked', 'expired'
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "invitations" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "email" character varying(255) NOT NULL,
        "role" "public"."org_role_enum" NOT NULL,
        "token_hash" character varying(128) NOT NULL,
        "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "status" "public"."invitation_status_enum" NOT NULL DEFAULT 'pending',
        "invited_by_user_id" uuid NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "accepted_at" TIMESTAMP WITH TIME ZONE,
        "revoked_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_invitations" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_invitations_token_hash" UNIQUE ("token_hash"),
        CONSTRAINT "FK_invitations_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_invitations_user"
          FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_invitations_invited_by"
          FOREIGN KEY ("invited_by_user_id") REFERENCES "users" ("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_invitations_organization_id" ON "invitations" ("organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_invitations_user_id" ON "invitations" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_invitations_token_hash" ON "invitations" ("token_hash")`,
    );

    // Partial unique index: at most one pending invitation per (org, email).
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_invitations_org_email_pending"
      ON "invitations" ("organization_id", "email")
      WHERE "status" = 'pending'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_invitations_org_email_pending"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_invitations_token_hash"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_invitations_user_id"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_invitations_organization_id"`);
    await queryRunner.query(`DROP TABLE "invitations"`);
    await queryRunner.query(`DROP TYPE "public"."invitation_status_enum"`);
  }
}
