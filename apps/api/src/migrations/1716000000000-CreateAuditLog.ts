import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * People-action audit log — records sensitive organization-level admin
 * actions (member invited/removed/role-changed, ownership transferred,
 * API key created/revoked) so org owners/admins have an accountable
 * trail.
 *
 * Notes:
 *  - `actor_label` / `target_label` are denormalised snapshots captured
 *    at write time. There are deliberately NO foreign keys to `users`
 *    or `api_keys`: an audit trail must survive deletion of the rows it
 *    references, so the labels carry the human-readable context.
 *  - `actor_user_id` is nullable so system-initiated actions (no human
 *    actor) can still be recorded.
 *  - `action` is a plain varchar rather than a PG enum type so new
 *    actions can ship without an `ALTER TYPE` migration; the closed set
 *    is enforced at the application layer via the `AuditAction` enum.
 *  - The composite index on `(organization_id, created_at)` is the hot
 *    path: every list query is org-scoped and ordered newest-first.
 *
 * Reversible.
 */
export class CreateAuditLog1716000000000 implements MigrationInterface {
  name = 'CreateAuditLog1716000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "audit_log" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "actor_user_id" uuid NULL,
        "actor_label" character varying(320) NOT NULL,
        "action" character varying(64) NOT NULL,
        "target_type" character varying(32) NOT NULL,
        "target_id" character varying(64) NULL,
        "target_label" character varying(320) NOT NULL,
        "metadata" jsonb NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_audit_log" PRIMARY KEY ("id"),
        CONSTRAINT "FK_audit_log_org" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_audit_log_org" ON "audit_log" ("organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_audit_log_org_created" ON "audit_log" ("organization_id", "created_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_audit_log_org_created"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_audit_log_org"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "audit_log"`);
  }
}
