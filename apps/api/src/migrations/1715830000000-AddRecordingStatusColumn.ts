import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 8.1 Track B — chunked / resumable upload for live-preview
 * recordings.
 *
 * Widens `live_preview_recordings.status` from `varchar(16)` to
 * `varchar(32)` to fit the new `'pending_upload'` and `'processing'`
 * states (14 + 10 chars) and replaces the existing CHECK constraint
 * to cover the full enum union.
 *
 * Lifecycle, post-migration:
 *   - `pending`         — single-PUT path, browser has not yet PUT.
 *                         Existing legacy rows.
 *   - `uploading`       — reserved for future streaming flows.
 *   - `pending_upload`  — multipart in flight (NEW — Track B).
 *   - `processing`      — multipart complete; thumbnail / HLS workers
 *                         draining (NEW — Track B).
 *   - `ready`           — finalised + post-processed.
 *   - `failed`          — abort / fail terminal state.
 *
 * Existing rows DEFAULT to `'ready'` is irrelevant here — we keep every
 * existing value untouched. The CHECK rewrite is a pure superset of the
 * 7.3 set, so no data migration is needed.
 *
 * Coordination: Track A's migration (`1715820000000-AddRecordingHlsColumns`)
 * adds NEW columns to the same table and does not touch `status`. The
 * `1715830000000` timestamp here sorts strictly after Track A's so the
 * two run cleanly in any partial-deploy ordering.
 */
export class AddRecordingStatusColumn1715830000000 implements MigrationInterface {
  name = 'AddRecordingStatusColumn1715830000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Drop the existing CHECK so the column rewrite is unconstrained.
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" DROP CONSTRAINT IF EXISTS "chk_recording_status"`,
    );

    // 2. Widen the column. The implicit cast from varchar(16) → varchar(32)
    //    is a no-op on Postgres so the rewrite is metadata-only.
    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" ALTER COLUMN "status" TYPE varchar(32)`,
    );

    // 3. Re-establish the CHECK with the expanded value set. The old
    //    rows (always one of the 7.3 values) are still valid under the
    //    superset, so the constraint can be added without `NOT VALID`.
    await queryRunner.query(`
      ALTER TABLE "live_preview_recordings"
        ADD CONSTRAINT "chk_recording_status"
        CHECK ("status" IN (
          'pending',
          'uploading',
          'pending_upload',
          'processing',
          'ready',
          'failed'
        ))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Map any 8.1-introduced states back into pre-migration values so the
    // narrower CHECK can be re-applied without rejecting existing rows.
    // We compress 'pending_upload' → 'pending' (closest semantic match in
    // the 7.3 set) and 'processing' → 'ready' (the only terminal-ish 7.3
    // state — anything mid-process at downgrade time is best treated as
    // already-ready since the workers will idempotently re-emit on the
    // next deploy).
    await queryRunner.query(`
      UPDATE "live_preview_recordings"
      SET "status" = 'pending'
      WHERE "status" = 'pending_upload'
    `);
    await queryRunner.query(`
      UPDATE "live_preview_recordings"
      SET "status" = 'ready'
      WHERE "status" = 'processing'
    `);

    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" DROP CONSTRAINT IF EXISTS "chk_recording_status"`,
    );

    await queryRunner.query(
      `ALTER TABLE "live_preview_recordings" ALTER COLUMN "status" TYPE varchar(16)`,
    );

    await queryRunner.query(`
      ALTER TABLE "live_preview_recordings"
        ADD CONSTRAINT "chk_recording_status"
        CHECK ("status" IN ('pending', 'uploading', 'ready', 'failed'))
    `);
  }
}
