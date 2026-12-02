import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Emergency MEDIA alert — a video takeover that may play WITH sound.
 *
 * Additive, idempotent, reversible. Extends the P2 Emergency Alert
 * (`alert_broadcasts`) with a `media` content kind so a broadcast can take over
 * targeted screens with a public HLS (`.m3u8`) / progressive (`.mp4`) video,
 * optionally unmuted. Three pieces:
 *
 *   1. `alert_broadcasts.content_media_url` (text, nullable) — the emergency
 *      video URL for a `media` alert (NULL for `design` / `url` alerts).
 *   2. `alert_broadcasts.content_with_sound` (boolean NOT NULL DEFAULT false) —
 *      whether that media alert requests sound.
 *   3. Extend `CHK_alert_broadcasts_content_kind` to allow the new `'media'`
 *      kind alongside the existing `'design'` / `'url'`.
 *
 * No data backfill: existing rows are `design` / `url` (the new columns default
 * NULL / false), so the kind CHECK widening never violates an existing row.
 */
export class AddEmergencyMediaAlert1722500000000 implements MigrationInterface {
  name = 'AddEmergencyMediaAlert1722500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. New columns (additive, idempotent). content_with_sound defaults false
    //    so existing rows satisfy the NOT NULL without a backfill.
    await queryRunner.query(
      `ALTER TABLE "alert_broadcasts" ` +
        `ADD COLUMN IF NOT EXISTS "content_media_url" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "alert_broadcasts" ` +
        `ADD COLUMN IF NOT EXISTS "content_with_sound" boolean NOT NULL DEFAULT false`,
    );

    // 2. Widen the content_kind CHECK to include 'media'. Drop-then-add (ADD
    //    CONSTRAINT has no IF NOT EXISTS); DROP IF EXISTS keeps it idempotent.
    await queryRunner.query(
      `ALTER TABLE "alert_broadcasts" ` +
        `DROP CONSTRAINT IF EXISTS "CHK_alert_broadcasts_content_kind"`,
    );
    await queryRunner.query(
      `ALTER TABLE "alert_broadcasts" ` +
        `ADD CONSTRAINT "CHK_alert_broadcasts_content_kind" ` +
        `CHECK ("content_kind" IN ('design','url','media'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Revert the kind CHECK to its original ('design','url') set first — drop
    // any 'media' rows would otherwise violate it, so neutralise them before
    // re-adding the narrower constraint.
    await queryRunner.query(
      `ALTER TABLE "alert_broadcasts" ` +
        `DROP CONSTRAINT IF EXISTS "CHK_alert_broadcasts_content_kind"`,
    );
    await queryRunner.query(
      `UPDATE "alert_broadcasts" SET "content_kind" = 'url', ` +
        `"content_url" = COALESCE("content_url", "content_media_url") ` +
        `WHERE "content_kind" = 'media'`,
    );
    await queryRunner.query(
      `ALTER TABLE "alert_broadcasts" ` +
        `ADD CONSTRAINT "CHK_alert_broadcasts_content_kind" ` +
        `CHECK ("content_kind" IN ('design','url'))`,
    );

    await queryRunner.query(
      `ALTER TABLE "alert_broadcasts" ` +
        `DROP COLUMN IF EXISTS "content_with_sound"`,
    );
    await queryRunner.query(
      `ALTER TABLE "alert_broadcasts" ` +
        `DROP COLUMN IF EXISTS "content_media_url"`,
    );
  }
}
