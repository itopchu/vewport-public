import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * P1 content-source bridges (Canva / Slides-Office / live data) — additive,
 * idempotent, reversible schema.
 *
 * `media_assets` gains four nullable columns:
 *   - `embed_refresh_seconds` int  — EMBED iframe-reload cadence (Slides / Power
 *     BI dashboards). NULL ⇒ no reload.
 *   - `import_source` varchar(32)  — provenance of an imported asset
 *     ('canva' | 'office'). NULL for normal uploads / embeds / streams.
 *   - `import_ref` varchar(255)    — the source-side id (Canva design id, or
 *     `<sourceMediaId>:<pageIndex>` for an office page) used to find + overwrite
 *     the same asset on re-import.
 *   - `derived_playlist_id` uuid   — for a `.pptx`/`.pdf` source DOCUMENT, the
 *     per-page Playlist the office-convert worker generated.
 * Plus a UNIQUE index on (organization_id, import_source, import_ref): Postgres
 * treats the all-NULL non-imported rows as distinct, so they never collide,
 * while a repeat Canva/office import of the same source overwrites in place.
 *
 * `canva_connections` (new) holds one per-org Canva Connect OAuth grant with
 * the access/refresh tokens ENCRYPTED at rest (AES-256-GCM via SecretCipher —
 * same posture as `stream_connections.secret_ciphertext`). The plaintext token
 * never lands in a column. The feature ships dark (no CANVA_CLIENT_ID), so this
 * table simply stays empty until an operator connects Canva.
 *
 * All guarded with IF NOT EXISTS / IF EXISTS so a re-run (or a rolling deploy)
 * never errors.
 */
export class AddContentSourceBridges1720500000000 implements MigrationInterface {
  name = 'AddContentSourceBridges1720500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "embed_refresh_seconds" integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "import_source" varchar(32)`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "import_ref" varchar(255)`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "derived_playlist_id" uuid`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_media_assets_org_import" ` +
        `ON "media_assets" ("organization_id", "import_source", "import_ref")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "canva_connections" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "connected_by_user_id" uuid,
        "access_token_ciphertext" text NOT NULL,
        "refresh_token_ciphertext" text,
        "token_hint" varchar(64),
        "expires_at" timestamptz,
        "scope" text,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_canva_connections_org" UNIQUE ("organization_id"),
        CONSTRAINT "FK_canva_connections_org" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "canva_connections"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_media_assets_org_import"`);
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "derived_playlist_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "import_ref"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "import_source"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "embed_refresh_seconds"`,
    );
  }
}
