import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAnalytics1714700000000 implements MigrationInterface {
  name = 'CreateAnalytics1714700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "play_events" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "screen_id" uuid NOT NULL,
        "design_id" uuid,
        "playlist_id" uuid,
        "playlist_item_id" uuid,
        "started_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "duration_seconds" int NOT NULL,
        "ended_reason" character varying(32) NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_play_events" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_play_events_ended_reason"
          CHECK ("ended_reason" IN ('completed','skipped','error','replaced','screen_offline')),
        CONSTRAINT "CHK_play_events_duration_non_negative"
          CHECK ("duration_seconds" >= 0),
        CONSTRAINT "FK_play_events_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_play_events_screen"
          FOREIGN KEY ("screen_id") REFERENCES "screens" ("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_play_events_org_started" ON "play_events" ("organization_id", "started_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_play_events_screen_started" ON "play_events" ("screen_id", "started_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_play_events_design" ON "play_events" ("design_id") WHERE "design_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_play_events_design"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_play_events_screen_started"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."IDX_play_events_org_started"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "play_events"`);
  }
}
