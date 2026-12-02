import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 5 Track C (Billing) — Stripe customer columns on organizations,
 * plus a billing_events ledger used for webhook dedup.
 *
 * Notes:
 *  - No Postgres ENUM for event.type (per project style — see Decision #81,
 *    also applied in templates migration). `type` is varchar(128) + index.
 *  - `stripe_subscription_id` index is partial: only rows with a live
 *    subscription participate, keeping the btree small.
 *  - `payload` stored as jsonb so we can query / replay events if needed.
 */
export class CreateBillingArtifacts1714800000000 implements MigrationInterface {
  name = 'CreateBillingArtifacts1714800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "stripe_customer_id" text NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "stripe_subscription_id" text NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "stripe_price_id" text NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "screen_addon_quantity" int NOT NULL DEFAULT 0`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_orgs_stripe_customer" ON "organizations" ("stripe_customer_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_orgs_stripe_subscription" ON "organizations" ("stripe_subscription_id") WHERE "stripe_subscription_id" IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE "billing_events" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "stripe_event_id" character varying(255) NOT NULL,
        "type" character varying(128) NOT NULL,
        "payload" jsonb NOT NULL,
        "processed_at" TIMESTAMP WITH TIME ZONE,
        "received_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_billing_events" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_billing_events_stripe_event_id" UNIQUE ("stripe_event_id")
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_billing_events_type" ON "billing_events" ("type")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_billing_events_received_at" ON "billing_events" ("received_at" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_billing_events_received_at"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_billing_events_type"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "billing_events"`);

    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_orgs_stripe_subscription"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_orgs_stripe_customer"`);

    await queryRunner.query(`ALTER TABLE "organizations" DROP COLUMN IF EXISTS "screen_addon_quantity"`);
    await queryRunner.query(`ALTER TABLE "organizations" DROP COLUMN IF EXISTS "stripe_price_id"`);
    await queryRunner.query(`ALTER TABLE "organizations" DROP COLUMN IF EXISTS "stripe_subscription_id"`);
    await queryRunner.query(`ALTER TABLE "organizations" DROP COLUMN IF EXISTS "stripe_customer_id"`);
  }
}
