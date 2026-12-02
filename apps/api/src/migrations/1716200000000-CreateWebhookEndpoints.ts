import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Outbound-webhook tables.
 *
 * Two tables ship together:
 *
 *  - `webhook_endpoints` — per-org registered receiver URLs. Each row
 *    carries the destination `url`, the per-endpoint HMAC signing
 *    `secret` (generated server-side on create), an `enabled` flag, the
 *    `event_types` JSONB string array of subscribed
 *    {@link WebhookEventType}s, and an optional `description`.
 *    `event_types` is JSONB rather than a PG array/enum so a new event
 *    kind can ship without an `ALTER TYPE` migration — the closed set
 *    is enforced in the application layer.
 *
 *  - `webhook_deliveries` — the delivery-observability ledger. One row
 *    per (endpoint, event) delivery attempt-set: created `pending` when
 *    a delivery job is enqueued and updated by the delivery worker on
 *    every attempt. `event_data` stores the event-specific payload
 *    block (JSONB) so a retry rebuilds a byte-identical request body —
 *    required for the HMAC signature to stay valid across attempts.
 *    Only the most recent ~50 rows per endpoint are retained — the
 *    application prunes older rows on insert.
 *
 * Both tables cascade-delete with their owning organization / endpoint.
 *
 * Reversible.
 */
export class CreateWebhookEndpoints1716200000000 implements MigrationInterface {
  name = 'CreateWebhookEndpoints1716200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "webhook_endpoints" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "url" character varying(2048) NOT NULL,
        "secret" character varying(128) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "event_types" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "description" character varying(500) NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_webhook_endpoints" PRIMARY KEY ("id"),
        CONSTRAINT "FK_webhook_endpoints_org" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_webhook_endpoints_org" ON "webhook_endpoints" ("organization_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "webhook_deliveries" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "endpoint_id" uuid NOT NULL,
        "event_type" character varying(48) NOT NULL,
        "payload_hash" character varying(64) NOT NULL,
        "event_data" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "status" character varying(16) NOT NULL,
        "response_status" integer NULL,
        "attempts" integer NOT NULL DEFAULT 0,
        "last_error" text NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "delivered_at" TIMESTAMP WITH TIME ZONE NULL,
        CONSTRAINT "PK_webhook_deliveries" PRIMARY KEY ("id"),
        CONSTRAINT "FK_webhook_deliveries_endpoint" FOREIGN KEY ("endpoint_id")
          REFERENCES "webhook_endpoints"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_webhook_deliveries_endpoint" ON "webhook_deliveries" ("endpoint_id")`,
    );
    // The dashboard's delivery-log query: most-recent rows per endpoint.
    // Also the path the pruner uses to find rows beyond the retention cap.
    await queryRunner.query(
      `CREATE INDEX "IDX_webhook_deliveries_endpoint_created" ON "webhook_deliveries" ("endpoint_id", "created_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_webhook_deliveries_endpoint_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_webhook_deliveries_endpoint"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "webhook_deliveries"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_webhook_endpoints_org"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "webhook_endpoints"`);
  }
}
