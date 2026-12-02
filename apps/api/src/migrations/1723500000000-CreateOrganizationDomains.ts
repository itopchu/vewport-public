import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Organization DNS-verified email domains — the trust anchor that closes the
 * P0 SAML cross-tenant account-takeover hole (2026-07-19).
 *
 * Before this table, `SamlService.findOrCreateSamlUser` matched the asserted
 * email against the entire `users` table with no organization predicate, while
 * the certificate authenticating that assertion (`saml_connections.
 * idp_certificate`) is tenant-supplied. One free signup therefore bought a
 * session as any user on the platform. After this change an IdP may only vouch
 * for an email whose domain its org has proven — via DNS TXT — that it controls.
 *
 * Schema notes:
 *  - `domain` is UNIQUE GLOBALLY, not per organization. Per-org uniqueness
 *    would let org B verify a domain org A already owns and reopen the exact
 *    takeover against A's users. First org to verify a domain wins.
 *  - `verified_at` NULL means UNPROVEN. Authorization reads this column, never
 *    the mere existence of the row, so an unverified row grants nothing.
 *  - Cascade-deletes with the owning organization, matching `saml_connections`.
 *
 * DEPLOY NOTE: this is additive and creates no rows, so existing orgs start
 * with zero verified domains. That is deliberate and it is a BREAKING change
 * for SAML JIT provisioning: an org using SSO must verify its domain before new
 * users can be provisioned or linked. Users who are ALREADY members of the org
 * keep signing in uninterrupted — the domain gate only guards the paths that
 * ADD a person to an org. Verify domains for any live SSO tenant before or
 * immediately after this deploy.
 */
export class CreateOrganizationDomains1723500000000
  implements MigrationInterface
{
  name = 'CreateOrganizationDomains1723500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "organization_domains" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "domain" character varying(253) NOT NULL,
        "verification_token" character varying(128) NOT NULL,
        "verified_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_organization_domains" PRIMARY KEY ("id"),
        CONSTRAINT "FK_organization_domains_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id")
          ON DELETE CASCADE
      )
    `);

    // Global uniqueness — see the docblock. This is a security constraint, not
    // a data-hygiene one: dropping it reopens the cross-tenant takeover.
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_organization_domains_domain" ON "organization_domains" ("domain")`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_organization_domains_organization_id" ON "organization_domains" ("organization_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_organization_domains_organization_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_organization_domains_domain"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "organization_domains"`);
  }
}
