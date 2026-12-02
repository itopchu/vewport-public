import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Platform-level (SUPER_ADMIN) audit log — records the privileged
 * owner-console actions a platform administrator performs: granting /
 * revoking SUPER_ADMIN, editing a plan's runtime limits, and changing
 * the post-cancellation content-retention window. Each row captures the
 * actor, the target, the before/after of any setting touched, the source
 * IP, and when it happened.
 *
 * NOT org-scoped — by design:
 *  - These actions are platform-wide and belong to no single tenant
 *    (e.g. "edit the STARTER plan's limits" has no owning organization),
 *    so this table deliberately has NO `organization_id` column and NO
 *    foreign key to `organizations`. It is the one legitimate
 *    non-org-scoped audit table. Read access is gated by SUPER_ADMIN
 *    (`SystemRoleGuard`), not tenant isolation.
 *
 * Other notes (mirrors the org-scoped `audit_log` conventions):
 *  - `actor_email` is a denormalised snapshot captured at write time;
 *    there is deliberately NO foreign key to `users` so the trail
 *    survives deletion of the actor.
 *  - `actor_user_id` is nullable so system-initiated actions (no human
 *    actor) can still be recorded.
 *  - `action` / `target_type` are plain varchars rather than PG enum
 *    types so new actions can ship without an `ALTER TYPE` migration; the
 *    closed sets are enforced at the application layer.
 *  - Additive + reversible: a brand-new, independent table. Nothing else
 *    references it, so `down()` simply drops it.
 */
export class CreatePlatformAuditLog1719400000000 implements MigrationInterface {
  name = 'CreatePlatformAuditLog1719400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "platform_audit_log" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "actor_user_id" uuid NULL,
        "actor_email" character varying(320) NOT NULL,
        "action" character varying(64) NOT NULL,
        "target_type" character varying(32) NOT NULL,
        "target_id" character varying(64) NULL,
        "metadata" jsonb NULL,
        "ip" character varying(64) NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_platform_audit_log" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_platform_audit_log_created" ON "platform_audit_log" ("created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_platform_audit_log_action" ON "platform_audit_log" ("action")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_platform_audit_log_action"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_platform_audit_log_created"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "platform_audit_log"`);
  }
}
