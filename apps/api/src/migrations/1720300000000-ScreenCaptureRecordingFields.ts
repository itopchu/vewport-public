import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Screen-capture recordings (SA-16 / ST-11) — additive schema for recording
 * what a DEPLOYED screen shows over a chosen window.
 *
 * Two columns on `live_preview_recordings` (we reuse the table rather than
 * fork it, so the retention / HLS / share-token half is shared untouched):
 *   - `source` varchar(32), DEFAULT 'designer_preview' — what produced the
 *     row. The DEFAULT backfills every existing row to the legacy designer
 *     path, so behaviour is unchanged with no data migration.
 *   - `screen_id` uuid NULL — the recorded screen for a `'screen_capture'`
 *     row, NULL for designer previews. No FK (soft reference): a recording's
 *     history must outlive the screen it captured, mirroring the no-FK
 *     `designer_user_id` decision. A partial index keeps the
 *     "recordings for this screen" lookup off the NULL designer-preview rows.
 *
 * Idempotent: IF NOT EXISTS / IF EXISTS guards everywhere so a re-run (or a
 * rolling deploy) never errors. `down()` drops both columns + the index.
 */
export class ScreenCaptureRecordingFields1720300000000
  implements MigrationInterface
{
  name = 'ScreenCaptureRecordingFields1720300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" ` +
        `ADD COLUMN IF NOT EXISTS "source" varchar(32) NOT NULL DEFAULT 'designer_preview'`,
    );
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" ` +
        `ADD COLUMN IF NOT EXISTS "screen_id" uuid`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_recordings_screen_id" ` +
        `ON "live_preview_recordings" ("screen_id") WHERE "screen_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_recordings_screen_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" DROP COLUMN IF EXISTS "screen_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" DROP COLUMN IF EXISTS "source"`,
    );
  }
}
