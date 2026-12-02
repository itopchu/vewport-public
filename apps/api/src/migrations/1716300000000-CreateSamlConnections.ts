import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-organization SAML 2.0 SSO connections.
 *
 * One table — `saml_connections` — holds at most one row per
 * organization (enforced by a UNIQUE index on `organization_id`). Each
 * row carries the three coordinates `@node-saml/passport-saml` needs to
 * validate an inbound SAML assertion: the IdP's `idp_entity_id`
 * (issuer), `idp_sso_url` (the SSO login URL the browser is redirected
 * to), and `idp_certificate` (the IdP's public x509 signing certificate,
 * PEM). `default_role` is the {@link OrgRole} granted to JIT-provisioned
 * users — defaulting to `viewer`, the least-privilege role.
 *
 * The certificate is the *public* half of the IdP signing key, not
 * secret material, so it is stored as plain `text` and returned to org
 * admins. The connection cascade-deletes with its owning organization.
 *
 * `default_role` reuses the existing `org_role` PostgreSQL enum already
 * created by the memberships migration — no new enum type is added.
 *
 * Reversible.
 */
export class CreateSamlConnections1716300000000 implements MigrationInterface {
  name = 'CreateSamlConnections1716300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "saml_connections" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "enabled" boolean NOT NULL DEFAULT false,
        "idp_entity_id" character varying(1024) NOT NULL,
        "idp_sso_url" character varying(2048) NOT NULL,
        "idp_certificate" text NOT NULL,
        "default_role" "public"."org_role_enum" NOT NULL DEFAULT 'viewer',
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_saml_connections" PRIMARY KEY ("id"),
        CONSTRAINT "FK_saml_connections_org" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    // UNIQUE — exactly one SAML connection per organization. The
    // SP-initiated login path resolves a connection from an org slug,
    // so the org→connection relationship must be unambiguous.
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_saml_connections_org" ON "saml_connections" ("organization_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_saml_connections_org"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "saml_connections"`);
  }
}
