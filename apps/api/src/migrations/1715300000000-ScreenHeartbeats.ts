import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 6.2 — Track C (Decision #85 supersession + Decision #88 retention).
 *
 * Creates the `screen_heartbeats` append-only trail used by the analytics
 * uptime calculation. Each row is a persisted copy of a WebSocket heartbeat
 * received by `ScreensGateway.onHeartbeat`. The table backs the uptime-from-
 * heartbeats path in `AnalyticsService` (supersedes the old last_seen_at
 * approximation) and is pruned to a 7-day rolling window by
 * `HeartbeatRetentionService`.
 *
 * Design notes:
 *   - Primary key is a uuid rather than (screen_id, received_at) so duplicate
 *     timestamps from overlapping heartbeats on flaky networks don't conflict
 *     (jsonb `metadata` may still differ between them).
 *   - ON DELETE CASCADE on `screen_id` so deleting a screen wipes its trail.
 *   - Composite index (screen_id, received_at DESC) covers the two hot query
 *     shapes: `count where screen_id = ? and received_at >= ?` (uptime) and
 *     the eventual "most-recent 100 heartbeats for a screen" detail view.
 */
export class ScreenHeartbeats1715300000000 implements MigrationInterface {
  name = 'ScreenHeartbeats1715300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "screen_heartbeats" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "screen_id" uuid NOT NULL,
        "received_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
        CONSTRAINT "PK_screen_heartbeats" PRIMARY KEY ("id"),
        CONSTRAINT "FK_screen_heartbeats_screen" FOREIGN KEY ("screen_id")
          REFERENCES "screens"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX "IDX_screen_heartbeats_screen_received_at"
        ON "screen_heartbeats" ("screen_id", "received_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_screen_heartbeats_screen_received_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "screen_heartbeats"`);
  }
}
