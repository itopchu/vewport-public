import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Multi-site model, Phase 1 — introduce the `sites` (location/venue) table and
 * make screens + the kiosk domain site-scoped.
 *
 *  1. Create `sites` (org has many; one `is_default` per org).
 *  2. Seed exactly one default "Main site" for every existing organization.
 *  3. Add `site_id` to `screens` and the four kiosk tables, backfill every row
 *     to its org's default site (kiosk_orders / queue_tickets derive theirs from
 *     the ordering screen when present, else the default), then enforce NOT NULL
 *     + a CASCADE FK + a composite (org, site) index.
 *
 * Backfill-then-tighten so existing prod data (screens) lands cleanly in the
 * auto-created default site; the kiosk tables are undeployed but are backfilled
 * the same way for local dev DBs that already ran the kiosk migrations.
 */
export class AddSitesAndSiteScoping1722400000000 implements MigrationInterface {
  name = 'AddSitesAndSiteScoping1722400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. sites table -------------------------------------------------------
    await queryRunner.query(`
      CREATE TABLE "sites" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "name" character varying(120) NOT NULL,
        "slug" character varying(80) NOT NULL,
        "timezone" character varying(64),
        "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "is_default" boolean NOT NULL DEFAULT false,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_sites" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_sites_org_slug" UNIQUE ("organization_id", "slug"),
        CONSTRAINT "FK_sites_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_sites_org" ON "sites" ("organization_id")`,
    );

    // 2. one default site per existing org --------------------------------
    await queryRunner.query(`
      INSERT INTO "sites" ("id", "organization_id", "name", "slug", "timezone", "metadata", "is_default", "created_at", "updated_at")
      SELECT uuid_generate_v4(), o."id", 'Main site', 'main-site', NULL, '{}'::jsonb, true, now(), now()
      FROM "organizations" o
      WHERE NOT EXISTS (SELECT 1 FROM "sites" s WHERE s."organization_id" = o."id")
    `);

    // 3a. screens.site_id --------------------------------------------------
    await queryRunner.query(`ALTER TABLE "screens" ADD COLUMN "site_id" uuid`);
    await queryRunner.query(`
      UPDATE "screens" sc SET "site_id" = d."id"
      FROM "sites" d
      WHERE d."organization_id" = sc."organization_id" AND d."is_default" = true AND sc."site_id" IS NULL
    `);
    await queryRunner.query(`ALTER TABLE "screens" ALTER COLUMN "site_id" SET NOT NULL`);
    await queryRunner.query(`
      ALTER TABLE "screens" ADD CONSTRAINT "FK_screens_site"
        FOREIGN KEY ("site_id") REFERENCES "sites" ("id") ON DELETE CASCADE
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_screens_org_site" ON "screens" ("organization_id", "site_id")`,
    );

    // 3b. kiosk_apps.site_id + kiosk_catalogs.site_id (org-default backfill)
    for (const table of ['kiosk_apps', 'kiosk_catalogs']) {
      await queryRunner.query(`ALTER TABLE "${table}" ADD COLUMN "site_id" uuid`);
      await queryRunner.query(`
        UPDATE "${table}" t SET "site_id" = d."id"
        FROM "sites" d
        WHERE d."organization_id" = t."organization_id" AND d."is_default" = true AND t."site_id" IS NULL
      `);
      await queryRunner.query(`ALTER TABLE "${table}" ALTER COLUMN "site_id" SET NOT NULL`);
      await queryRunner.query(`
        ALTER TABLE "${table}" ADD CONSTRAINT "FK_${table}_site"
          FOREIGN KEY ("site_id") REFERENCES "sites" ("id") ON DELETE CASCADE
      `);
      await queryRunner.query(
        `CREATE INDEX "IDX_${table}_org_site" ON "${table}" ("organization_id", "site_id")`,
      );
    }

    // 3c. kiosk_orders.site_id + kiosk_queue_tickets.site_id
    //     (derive from the ordering screen's site first, fall back to default)
    for (const table of ['kiosk_orders', 'kiosk_queue_tickets']) {
      await queryRunner.query(`ALTER TABLE "${table}" ADD COLUMN "site_id" uuid`);
      await queryRunner.query(`
        UPDATE "${table}" t SET "site_id" = sc."site_id"
        FROM "screens" sc
        WHERE sc."id" = t."screen_id" AND t."site_id" IS NULL
      `);
      await queryRunner.query(`
        UPDATE "${table}" t SET "site_id" = d."id"
        FROM "sites" d
        WHERE d."organization_id" = t."organization_id" AND d."is_default" = true AND t."site_id" IS NULL
      `);
      await queryRunner.query(`ALTER TABLE "${table}" ALTER COLUMN "site_id" SET NOT NULL`);
      await queryRunner.query(`
        ALTER TABLE "${table}" ADD CONSTRAINT "FK_${table}_site"
          FOREIGN KEY ("site_id") REFERENCES "sites" ("id") ON DELETE CASCADE
      `);
      await queryRunner.query(
        `CREATE INDEX "IDX_${table}_org_site" ON "${table}" ("organization_id", "site_id")`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [
      'kiosk_queue_tickets',
      'kiosk_orders',
      'kiosk_catalogs',
      'kiosk_apps',
    ]) {
      await queryRunner.query(`DROP INDEX IF EXISTS "IDX_${table}_org_site"`);
      await queryRunner.query(`ALTER TABLE "${table}" DROP CONSTRAINT IF EXISTS "FK_${table}_site"`);
      await queryRunner.query(`ALTER TABLE "${table}" DROP COLUMN IF EXISTS "site_id"`);
    }

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_screens_org_site"`);
    await queryRunner.query(`ALTER TABLE "screens" DROP CONSTRAINT IF EXISTS "FK_screens_site"`);
    await queryRunner.query(`ALTER TABLE "screens" DROP COLUMN IF EXISTS "site_id"`);

    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_sites_org"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "sites"`);
  }
}
