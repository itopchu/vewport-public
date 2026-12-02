import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 8.0 / Track B — tokenized public share URLs for live-preview
 * recordings.
 *
 * Adds `recording_share_tokens`, the row that backs the "Copy share link"
 * affordance on the recordings detail page. An EDITOR (or higher) mints a
 * row with a 64-byte URL-safe random `token` and a `expires_at` cutoff;
 * anyone with the URL `/share/<token>` can resolve the recording metadata
 * + a presigned playback URL without a JWT — the token IS the auth.
 *
 * Schema notes:
 *  - `recording_id` cascades on the parent recording's delete so a row
 *    pointing at a vanished recording can never be resolved.
 *  - `token` is `varchar(64)` because `crypto.randomBytes(32).toString
 *    ('base64url')` produces a 43-char string (32 * 8 / 6 ≈ 42.67, rounded
 *    up); 64 leaves a comfortable headroom if we ever lengthen the seed.
 *  - `created_by_user_id` is opaque — NO FK to `users`. A share link's
 *    audit trail must outlive the user who minted it (Decision #124).
 *  - `revoked_at` is nullable; a revoke is just a one-way flip from NULL
 *    to `now()` so the resolver can short-circuit without deleting the
 *    history.
 *  - `view_count` + `last_viewed_at` are for the share-management UI.
 *
 * Indexes:
 *  - `idx_share_tokens_token` is a UNIQUE B-tree over `token` — the
 *    public resolver's only access pattern is a token equality lookup,
 *    so the index doubles as the uniqueness guarantee.
 *  - `idx_share_tokens_recording` is a non-unique index over
 *    `recording_id` — supports the JWT-gated `GET .../share-tokens`
 *    listing (one recording, many tokens).
 */
export class CreateRecordingShareTokens1715810000000
  implements MigrationInterface
{
  name = 'CreateRecordingShareTokens1715810000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "recording_share_tokens" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "recording_id" uuid NOT NULL,
        "token" varchar(64) NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "created_by_user_id" uuid NOT NULL,
        "view_count" integer NOT NULL DEFAULT 0,
        "last_viewed_at" timestamptz,
        "revoked_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_recording_share_tokens" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_recording_share_tokens_token" UNIQUE ("token"),
        CONSTRAINT "FK_recording_share_tokens_recording"
          FOREIGN KEY ("recording_id")
          REFERENCES "live_preview_recordings"("id")
          ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_share_tokens_token"
        ON "recording_share_tokens" ("token")
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_share_tokens_recording"
        ON "recording_share_tokens" ("recording_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_share_tokens_recording"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_share_tokens_token"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "recording_share_tokens"`);
  }
}
