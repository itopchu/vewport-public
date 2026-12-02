import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 7.3 / Track A — server-side library for live-preview recordings.
 *
 * Creates `live_preview_recordings`, the persistence layer behind the
 * Phase 7 designer "save recording" feature. A row is inserted in
 * `pending` state when the API issues a presigned PUT URL; finalize
 * flips it to `ready` once the browser has uploaded the webm blob.
 *
 * Schema notes:
 *  - `id` is a client-supplied uuid (the API generates it via uuidv4()
 *    so the storage key — `recordings/<orgId>/<id>.webm` — can be
 *    materialized BEFORE the row is INSERTed). This avoids a two-phase
 *    write where we'd otherwise have to UPDATE the storage key after
 *    the DB assigns a primary key.
 *  - `organization_id` cascades on org delete (cleans up the row). S3
 *    objects need a separate retention sweep (Track C).
 *  - `designer_user_id` has NO FK to `users` — the recording history
 *    must outlive the user who captured it. The application layer
 *    treats this column as opaque for presentation; no RI on it.
 *  - `target_screen_ids` is a `uuid[]` rather than a join table because
 *    the value is immutable (set once at start time) and we never query
 *    "all recordings that include screen X" — the only access pattern
 *    is "load recording → render its screen list".
 *  - `status` is varchar+CHECK rather than a Postgres enum. Adding a new
 *    state later won't require an `ALTER TYPE … ADD VALUE` (which is
 *    forward-only). The CHECK enforces the same correctness guarantee
 *    at write time.
 *  - The hot list query is "ORDER BY started_at DESC WHERE org_id = ?" —
 *    `idx_recordings_org_started` is a composite covering exactly that
 *    shape. The retention sweep (Track C) hits "WHERE status != 'ready'"
 *    for stuck rows and "WHERE created_at < cutoff" for expired ready
 *    rows; the partial index on `status` covers the first, the org
 *    composite suffices for the second.
 */
export class CreateLivePreviewRecordings1715700000000 implements MigrationInterface {
  name = 'CreateLivePreviewRecordings1715700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "live_preview_recordings" (
        "id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "designer_user_id" uuid NOT NULL,
        "name" varchar(200) NOT NULL,
        "target_screen_ids" uuid[] NOT NULL DEFAULT '{}'::uuid[],
        "started_at" timestamptz NOT NULL,
        "ended_at" timestamptz,
        "duration_ms" integer,
        "size_bytes" bigint,
        "mime_type" varchar(64),
        "storage_key" varchar(500),
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_live_preview_recordings" PRIMARY KEY ("id"),
        CONSTRAINT "chk_recording_status"
          CHECK ("status" IN ('pending', 'uploading', 'ready', 'failed')),
        CONSTRAINT "FK_live_preview_recordings_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_recordings_org_started"
        ON "live_preview_recordings" ("organization_id", "started_at" DESC)
    `);

    // Partial index — only the small population of in-flight / failed
    // rows the retention sweep cares about. Excluding 'ready' (the
    // overwhelming majority) keeps the index tight.
    await queryRunner.query(`
      CREATE INDEX "idx_recordings_status"
        ON "live_preview_recordings" ("status")
        WHERE "status" != 'ready'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_recordings_status"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_recordings_org_started"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "live_preview_recordings"`);
  }
}
