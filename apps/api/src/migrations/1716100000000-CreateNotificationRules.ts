import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Notification / alerting tables.
 *
 * Two tables ship together:
 *
 *  - `notification_rules` — per-org rules describing an operational
 *    condition to watch (a screen offline too long, storage over a
 *    threshold, a pairing code that expired unused) and the channels an
 *    alert is delivered to. `kind` is a plain varchar rather than a PG
 *    enum type so new kinds can ship without an `ALTER TYPE` migration;
 *    the closed set is enforced in the application layer via the
 *    `NotificationRuleKind` enum. `conditions` and `channels` are JSONB
 *    — the shape varies per kind and the channel list is small/unbounded
 *    in practice.
 *
 *  - `notification_events` — the fire-state ledger. The scheduler must
 *    alert ONCE per transition into an alerting condition, not every
 *    tick. A row is created when a `(rule, subject)` pair first enters
 *    the alerting state (`fired_at` set, `resolved_at` NULL = "open").
 *    While an open row exists the scheduler suppresses re-fires; when
 *    the condition clears the row is resolved (`resolved_at` set),
 *    re-arming the pair so the next transition fires again. `subject_id`
 *    is the thing being alerted on — a screen id for the screen-centric
 *    kinds, or the org id for storage. A partial unique index enforces
 *    at most one OPEN event per `(rule_id, subject_id)`.
 *
 * Both tables cascade-delete with their owning organization / rule.
 *
 * Reversible.
 */
export class CreateNotificationRules1716100000000
  implements MigrationInterface
{
  name = 'CreateNotificationRules1716100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "notification_rules" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "kind" character varying(48) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "conditions" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "channels" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_notification_rules" PRIMARY KEY ("id"),
        CONSTRAINT "FK_notification_rules_org" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_notification_rules_org" ON "notification_rules" ("organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_notification_rules_org_created" ON "notification_rules" ("organization_id", "created_at")`,
    );
    // The scheduler's hot path: scan every enabled rule each tick.
    await queryRunner.query(
      `CREATE INDEX "IDX_notification_rules_enabled" ON "notification_rules" ("enabled")`,
    );

    await queryRunner.query(`
      CREATE TABLE "notification_events" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "rule_id" uuid NOT NULL,
        "subject_id" character varying(64) NOT NULL,
        "fired_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "resolved_at" TIMESTAMP WITH TIME ZONE NULL,
        CONSTRAINT "PK_notification_events" PRIMARY KEY ("id"),
        CONSTRAINT "FK_notification_events_rule" FOREIGN KEY ("rule_id")
          REFERENCES "notification_rules"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_notification_events_rule" ON "notification_events" ("rule_id")`,
    );
    // Lookup by (rule, subject) is how the scheduler decides fire vs.
    // suppress vs. resolve for each subject every tick.
    await queryRunner.query(
      `CREATE INDEX "IDX_notification_events_rule_subject" ON "notification_events" ("rule_id", "subject_id")`,
    );
    // At most one OPEN (un-resolved) event per (rule, subject): this is
    // the database-level guarantee behind "fire once per transition".
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_notification_events_open" ` +
        `ON "notification_events" ("rule_id", "subject_id") ` +
        `WHERE "resolved_at" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."UQ_notification_events_open"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_notification_events_rule_subject"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_notification_events_rule"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "notification_events"`);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_notification_rules_enabled"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_notification_rules_org_created"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_notification_rules_org"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "notification_rules"`);
  }
}
