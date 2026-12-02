import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Enrollment tokens — no-code screen provisioning (pairing-redesign P3.1).
 *
 * Adds `enrollment_tokens`, the row that backs an OWNER/ADMIN-minted one-time,
 * expiring, org-scoped enrollment link. A fresh player opens
 * `play.vewport.com?enroll=<token>` and self-binds with NO on-screen code; the
 * server validates the token, creates a screen in the org, mints + binds a device
 * token, and consumes the enrollment token.
 *
 * Schema notes:
 *  - `organization_id` cascades on the org's delete so a vanished org leaves no
 *    danling tokens.
 *  - `created_by_user_id` is opaque — NO FK to `users`. The provisioning audit
 *    trail must outlive the user who minted it (mirrors
 *    `recording_share_tokens.created_by_user_id`).
 *  - `token_hash` is `varchar(128)` storing the SHA-256 hex of the plaintext
 *    token — the plaintext is shown ONCE at mint and never persisted (mirrors
 *    `screens.token_hash` / `invitations.token_hash`).
 *  - `max_uses` (default 1) + `use_count` (default 0) enforce single-use or a
 *    small batch; `used_at` stamps the first consumption.
 *  - `metadata` jsonb default '{}' carries free-form provisioning hints.
 *
 * Indexes:
 *  - `idx_enrollment_tokens_hash` is a UNIQUE B-tree over `token_hash` — the
 *    validate path's only access pattern is a hash equality lookup, doubling as
 *    the uniqueness guarantee.
 *  - `idx_enrollment_tokens_org` is a non-unique index over `organization_id` —
 *    supports the org-scoped management list + the CASCADE.
 *  - `idx_enrollment_tokens_org_expiry` is a composite over
 *    `(organization_id, expires_at)` — supports listing/cleanup ordered by expiry
 *    within an org.
 */
export class CreateEnrollmentTokens1721300000000 implements MigrationInterface {
  name = 'CreateEnrollmentTokens1721300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "enrollment_tokens" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "created_by_user_id" uuid NOT NULL,
        "token_hash" varchar(128) NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "used_at" timestamptz,
        "max_uses" integer NOT NULL DEFAULT 1,
        "use_count" integer NOT NULL DEFAULT 0,
        "label" varchar(255),
        "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_enrollment_tokens" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_enrollment_tokens_token_hash" UNIQUE ("token_hash"),
        CONSTRAINT "FK_enrollment_tokens_organization"
          FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id")
          ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_enrollment_tokens_hash"
        ON "enrollment_tokens" ("token_hash")
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_enrollment_tokens_org"
        ON "enrollment_tokens" ("organization_id")
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_enrollment_tokens_org_expiry"
        ON "enrollment_tokens" ("organization_id", "expires_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_enrollment_tokens_org_expiry"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_enrollment_tokens_org"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_enrollment_tokens_hash"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "enrollment_tokens"`);
  }
}
