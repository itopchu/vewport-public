import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Invitation domain access policy (ADR 176; SECURITY.md I-34).
 *
 * Verified domains gain an opt-in ALLOW/BLOCK invitation policy:
 *
 *  - `organizations.domain_access_mode` (varchar(16), NOT NULL, default
 *    `'off'`): `off` | `allowlist` | `blocklist`. `off` — the default and the
 *    value stamped on every pre-existing row — changes nothing, so this is a
 *    behavior-neutral deploy. The policy gates ONLY the two membership-adding
 *    invitation paths (`POST /v1/organizations/me/members/invite` + invite
 *    accept); registration, OAuth org-assignment, and SAML JIT are untouched.
 *
 *  - `organization_access_rules`: the per-org allow/block entries. `pattern`
 *    is stored LOWERCASE — containing `@` it is an exact email, otherwise a
 *    bare domain. UNIQUE per (organization_id, rule, pattern): unlike
 *    `organization_domains` (whose GLOBAL uniqueness is a security property —
 *    see migration 1723500000000), a rule confers no cross-org authority, so
 *    two orgs may both list the same pattern. Cascade-deletes with the org.
 *
 * ACTIVATION GATE (deliberate): both modes are INERT while the org has zero
 * VERIFIED domains — enforced in code (`OrganizationAccessPolicyService`), not
 * schema. This is the additive-restriction inverse of I-21's "no fallback"
 * rule: an inert policy means "no NEW restriction", never "allow SAML JIT".
 *
 * Pure additive + reversible. Existing orgs start with mode `off` and zero
 * rules — byte-for-byte prior behavior.
 */
export class AddDomainAccessPolicy1724000000000 implements MigrationInterface {
  name = 'AddDomainAccessPolicy1724000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "domain_access_mode" character varying(16) NOT NULL DEFAULT 'off'`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "organization_access_rules" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "rule" character varying(8) NOT NULL,
        "pattern" character varying(320) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_organization_access_rules" PRIMARY KEY ("id"),
        CONSTRAINT "FK_organization_access_rules_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id")
          ON DELETE CASCADE
      )
    `);

    // Per-org uniqueness — a duplicate entry is a UX bug, not a security event
    // (contrast UQ_organization_domains_domain, which is global by design).
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_organization_access_rules_org_rule_pattern" ON "organization_access_rules" ("organization_id", "rule", "pattern")`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_organization_access_rules_organization_id" ON "organization_access_rules" ("organization_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_organization_access_rules_organization_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_organization_access_rules_org_rule_pattern"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "organization_access_rules"`);
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "domain_access_mode"`,
    );
  }
}
