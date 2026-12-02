import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Interactive-kiosk layer, Phase 2 — the kiosk domain tables.
 *
 *  - `kiosk_apps`          — interactive surfaces (hosted bundle / URL / design)
 *  - `kiosk_catalogs`      — priced menus (sections + items as jsonb)
 *  - `kiosk_orders`        — self-orders (line items as jsonb, priced server-side)
 *  - `kiosk_queue_tickets` — now-serving numbers (the "number terminal")
 *
 * All are org-scoped with an `ON DELETE CASCADE` FK to `organizations`. Status
 * / kind columns are stored as short varchars (matching the existing
 * data_sources / alerts convention) rather than Postgres enums, so adding a new
 * status value later needs no `ALTER TYPE`. Pure additive — no existing table
 * is touched.
 */
export class CreateKioskTables1722100000000 implements MigrationInterface {
  name = 'CreateKioskTables1722100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "kiosk_apps" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "name" character varying(120) NOT NULL,
        "source" character varying(16) NOT NULL,
        "app_url" character varying(2048),
        "hosted_key" text,
        "design_id" uuid,
        "interactive" boolean NOT NULL DEFAULT true,
        "allow_forms" boolean NOT NULL DEFAULT false,
        "required_capabilities" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "catalog_id" uuid,
        "idle_timeout_sec" integer NOT NULL DEFAULT 60,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_kiosk_apps" PRIMARY KEY ("id"),
        CONSTRAINT "FK_kiosk_apps_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_kiosk_apps_org_created" ON "kiosk_apps" ("organization_id", "created_at")`,
    );

    await queryRunner.query(`
      CREATE TABLE "kiosk_catalogs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "name" character varying(120) NOT NULL,
        "currency" character varying(3) NOT NULL DEFAULT 'EUR',
        "source" character varying(16) NOT NULL DEFAULT 'manual',
        "sections" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_kiosk_catalogs" PRIMARY KEY ("id"),
        CONSTRAINT "FK_kiosk_catalogs_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_kiosk_catalogs_org_created" ON "kiosk_catalogs" ("organization_id", "created_at")`,
    );

    await queryRunner.query(`
      CREATE TABLE "kiosk_orders" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "screen_id" uuid NOT NULL,
        "session_id" uuid,
        "status" character varying(16) NOT NULL DEFAULT 'submitted',
        "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "subtotal_minor" integer NOT NULL DEFAULT 0,
        "tax_minor" integer NOT NULL DEFAULT 0,
        "total_minor" integer NOT NULL DEFAULT 0,
        "currency" character varying(3) NOT NULL DEFAULT 'EUR',
        "queue_number" integer,
        "payment_status" character varying(16) NOT NULL DEFAULT 'none',
        "payment_provider" character varying(24) NOT NULL DEFAULT 'none',
        "payment_ref" text,
        "note" text,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_kiosk_orders" PRIMARY KEY ("id"),
        CONSTRAINT "FK_kiosk_orders_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_kiosk_orders_org_status" ON "kiosk_orders" ("organization_id", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_kiosk_orders_org_created" ON "kiosk_orders" ("organization_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_kiosk_orders_screen" ON "kiosk_orders" ("screen_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "kiosk_queue_tickets" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "screen_id" uuid,
        "order_id" uuid,
        "number" integer NOT NULL,
        "label" character varying(64),
        "status" character varying(16) NOT NULL DEFAULT 'waiting',
        "called_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_kiosk_queue_tickets" PRIMARY KEY ("id"),
        CONSTRAINT "FK_kiosk_queue_tickets_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_kiosk_queue_org_status" ON "kiosk_queue_tickets" ("organization_id", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_kiosk_queue_org_created" ON "kiosk_queue_tickets" ("organization_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_kiosk_queue_screen" ON "kiosk_queue_tickets" ("screen_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "kiosk_queue_tickets"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "kiosk_orders"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "kiosk_catalogs"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "kiosk_apps"`);
  }
}
