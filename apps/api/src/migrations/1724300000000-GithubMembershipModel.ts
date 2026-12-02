import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * ADR 182 (GitHub-model membership, 2026-07-23) — Sub-wave 2 schema.
 *
 * Additive + reversible. Three independent changes:
 *
 *  1. `organization_join_requests` — the domain request-to-join table. A user
 *     whose VERIFIED email domain matches an org's VERIFIED domain can request
 *     to join; an OWNER/ADMIN approves (→ active membership) or denies. The row
 *     IS the pending state — no membership exists until approval. A partial
 *     UNIQUE index on `(organization_id, user_id) WHERE status = 'pending'`
 *     makes a duplicate pending request a DB conflict, while a denied/approved
 *     row never blocks a later re-request.
 *
 *  2. `users.last_active_org_id` — a nullable UI hint (no FK) for the
 *     multi-workspace chooser. Confers no access; every request is still
 *     membership-verified.
 *
 *  3. `invitation_status_enum` gains `'declined'` — the authenticated
 *     invitation-inbox decline state (ADR 182). `ADD VALUE IF NOT EXISTS` runs
 *     fine inside the migration transaction here because the new value is NOT
 *     consumed by any statement in THIS migration (no row is written with it),
 *     matching migration 1718800000000's pattern.
 *
 * Enum type name is `organization_join_requests_status_enum` — TypeORM's
 * `{table}_{column}_enum` convention — so the entity mapping and the schema
 * agree with no synchronize drift.
 */
export class GithubMembershipModel1724300000000 implements MigrationInterface {
  name = 'GithubMembershipModel1724300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 3. Invitation DECLINED enum value — own statement, idempotent.
    await queryRunner.query(
      `ALTER TYPE "public"."invitation_status_enum" ADD VALUE IF NOT EXISTS 'declined'`,
    );

    // 2. Users last-active-org hint — nullable, no FK.
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_active_org_id" uuid`,
    );

    // 1a. Join-request status enum.
    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."organization_join_requests_status_enum" AS ENUM ('pending', 'approved', 'denied');
      EXCEPTION WHEN duplicate_object THEN null;
      END $$;
    `);

    // 1b. Join-request table.
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "organization_join_requests" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "email" character varying(255) NOT NULL,
        "status" "public"."organization_join_requests_status_enum" NOT NULL DEFAULT 'pending',
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "decided_at" TIMESTAMP WITH TIME ZONE,
        "decided_by_user_id" uuid,
        CONSTRAINT "PK_organization_join_requests" PRIMARY KEY ("id"),
        CONSTRAINT "FK_organization_join_requests_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id")
          ON DELETE CASCADE,
        CONSTRAINT "FK_organization_join_requests_user"
          FOREIGN KEY ("user_id") REFERENCES "users" ("id")
          ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_organization_join_requests_organization_id" ON "organization_join_requests" ("organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_organization_join_requests_user_id" ON "organization_join_requests" ("user_id")`,
    );

    // At most ONE pending request per (org, user). A denied/approved row is
    // excluded from the constraint so a later re-request is allowed.
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_organization_join_requests_org_user_pending" ` +
        `ON "organization_join_requests" ("organization_id", "user_id") WHERE "status" = 'pending'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_organization_join_requests_org_user_pending"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_organization_join_requests_user_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_organization_join_requests_organization_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "organization_join_requests"`);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."organization_join_requests_status_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "last_active_org_id"`,
    );
    // The 'declined' enum value is intentionally NOT removed: Postgres cannot
    // drop a single enum value without recreating the type, and leaving an
    // unused value is harmless + reversible-safe (re-running up() is a no-op).
  }
}
