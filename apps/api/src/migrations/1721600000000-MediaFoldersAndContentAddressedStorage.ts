import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Media folders + content-addressed storage — the three-layer inode model
 * (RFC: docs/proposals/media-folders-content-addressed-storage.md §8).
 *
 * ADDITIVE and object-safe: this migration MOVES NO STORAGE OBJECTS and
 * RE-ENCODES NOTHING. It only restructures the schema + backfills metadata.
 *
 * up():
 *   1. Create `media_folders` (the tree) and `media_contents` (the blob/inode),
 *      the latter carrying the `(org, checksum)` dedupe constraint that used to
 *      live on `media_assets`.
 *   2. Add `media_assets.folder_id` (FK → media_folders ON DELETE SET NULL) and
 *      `media_assets.content_id` (FK → media_contents ON DELETE RESTRICT), both
 *      nullable.
 *   3. Backfill exactly one `media_contents` row per `media_assets` row that has
 *      a `storage_key` (uploads/imports/office/recordings sources — EMBED/STREAM
 *      have NULL storage_key, so they get no blob and `content_id` stays NULL),
 *      copying every byte-derived field (checksum/mime/size/dims/thumbnail/
 *      renditions/hls/variants/status). The old `(org, checksum)` UNIQUE
 *      guarantees no duplicates, so this is a clean 1:1 backfill — no dedup,
 *      no object move, no CDN churn. Pre-finalize `pending_upload` rows carry a
 *      `pending:<id>` placeholder checksum that is unique per row, so they too
 *      backfill 1:1 without colliding.
 *   4. Set `content_id` on every backfilled entry.
 *   5. Auto-suffix any pre-existing duplicate `file_name`s at ROOT (folder_id
 *      NULL) per org so the new `(org, COALESCE(folder_id,sentinel), file_name)`
 *      uniqueness can be added without violation. Deterministic + idempotent.
 *   6. Drop `UQ_media_assets_org_checksum` (moved to media_contents) and add the
 *      COALESCE expression unique index on media_assets.
 *
 * down(): reverse — drop the expression index, restore the org-checksum UNIQUE
 *   on media_assets (only feasible because content_id was a clean 1:1 of the
 *   per-entry checksum), drop the FKs + columns, drop the two tables.
 */
export class MediaFoldersAndContentAddressedStorage1721600000000
  implements MigrationInterface
{
  name = 'MediaFoldersAndContentAddressedStorage1721600000000';

  // The COALESCE sentinel that makes root-folder (NULL folder_id) names unique.
  private readonly ROOT_SENTINEL = '00000000-0000-0000-0000-000000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ── 1. Tables ──────────────────────────────────────────────────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "media_folders" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "parent_id" uuid,
        "name" varchar(255) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_media_folders_org_parent_name" UNIQUE ("organization_id", "parent_id", "name"),
        CONSTRAINT "FK_media_folders_org" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_media_folders_parent" FOREIGN KEY ("parent_id")
          REFERENCES "media_folders"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_media_folders_org_parent" ` +
        `ON "media_folders" ("organization_id", "parent_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "media_contents" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "checksum_sha256" varchar(64) NOT NULL,
        "storage_key" text NOT NULL,
        "mime_type" varchar(128) NOT NULL,
        "file_size" bigint NOT NULL,
        "width" integer,
        "height" integer,
        "duration" double precision,
        "thumbnail_url" text,
        "renditions" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "hls_manifest_key" varchar(512),
        "transcode_status" varchar(16) NOT NULL DEFAULT 'pending',
        "optimized_variants" jsonb,
        "status" varchar(16) NOT NULL DEFAULT 'processing',
        -- GC grace clock (finding #5): the sweep judges the grace window from
        -- this column, not created_at, so a recently re-referenced blob is never
        -- reaped inside the window. Defaults to now() so any row inserted without
        -- an explicit value carries a sane clock; the backfill below seeds it
        -- from created_at for legacy rows.
        "last_referenced_at" timestamptz NOT NULL DEFAULT now(),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_media_contents_org_checksum" UNIQUE ("organization_id", "checksum_sha256"),
        CONSTRAINT "FK_media_contents_org" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_media_contents_org_created_at" ` +
        `ON "media_contents" ("organization_id", "created_at")`,
    );

    // ── 2. Columns on media_assets ─────────────────────────────────────────
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "folder_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "content_id" uuid`,
    );

    // ── 3. + 4. Backfill one blob per storage-backed entry, set content_id ──
    // The blob's id is generated; its created_at/updated_at copy the entry's so
    // the GC grace-TTL window is judged from when the bytes first appeared, not
    // from migration time. last_referenced_at also seeds from created_at so the
    // GC clock (finding #5) is sane for every legacy row. transcode_status
    // defaults handle legacy rows that pre-date the column (NULL → 'pending').
    // The blob status mirrors the entry's READY/FAILED (a PROCESSING entry →
    // blob still 'processing'). The data-modifying CTE links the entry in the
    // same pass.
    //
    // CRITICAL (finding #1): pre-finalize PENDING_UPLOAD rows DO carry a
    // storage_key (set at sign time) and a `pending:<id>` placeholder checksum,
    // so the naive `storage_key IS NOT NULL` predicate would mint a phantom blob
    // for them. That blob would have ZERO real references the instant finalize()
    // mints the real blob and links the entry to it — and the GC would then
    // delete the phantom blob's object, which IS the live finalized object
    // (data loss). Exclude pending rows (by status AND by the `pending:%`
    // checksum sentinel — belt and braces) so they keep content_id NULL until
    // finalize mints their real blob.
    await queryRunner.query(`
      WITH minted AS (
        INSERT INTO "media_contents" (
          "id", "organization_id", "checksum_sha256", "storage_key", "mime_type",
          "file_size", "width", "height", "duration", "thumbnail_url",
          "renditions", "hls_manifest_key", "transcode_status",
          "optimized_variants", "status", "last_referenced_at",
          "created_at", "updated_at"
        )
        SELECT
          gen_random_uuid(), m."organization_id", m."checksum_sha256", m."storage_key",
          m."mime_type", m."file_size", m."width", m."height", m."duration",
          m."thumbnail_url",
          COALESCE(m."renditions", '[]'::jsonb),
          m."hls_manifest_key",
          COALESCE(m."transcode_status", 'pending'),
          m."optimized_variants",
          CASE WHEN m."status" = 'ready' THEN 'ready'
               WHEN m."status" = 'failed' THEN 'failed'
               ELSE 'processing' END,
          m."created_at",
          m."created_at", m."updated_at"
        FROM "media_assets" m
        WHERE m."storage_key" IS NOT NULL
          AND m."checksum_sha256" IS NOT NULL
          AND m."status" <> 'pending_upload'
          AND m."checksum_sha256" NOT LIKE 'pending:%'
        RETURNING "id", "organization_id", "checksum_sha256"
      )
      UPDATE "media_assets" m
      SET "content_id" = minted."id"
      FROM minted
      WHERE m."organization_id" = minted."organization_id"
        AND m."checksum_sha256" = minted."checksum_sha256"
        AND m."storage_key" IS NOT NULL
        AND m."status" <> 'pending_upload'
        AND m."checksum_sha256" NOT LIKE 'pending:%'
    `);

    // ── 5. Auto-suffix pre-existing duplicate root file names per org ───────
    // Today (org, file_name) at root is NOT unique. Before adding the COALESCE
    // uniqueness, deterministically rename every duplicate-after-the-first.
    //
    // COLLISION-AWARE (finding #2): a fixed rank-based rename ("name (2).ext")
    // is unsafe — `name (2).ext` may ALREADY exist at root as a distinct entry,
    // so the rename would itself create a duplicate and the subsequent CREATE
    // UNIQUE INDEX would fail, aborting the whole migration. Instead, mirror the
    // runtime suffix helper: for each duplicate row (every row past the first of
    // its (org, file_name) group, ordered stably by created_at,id), increment n
    // and re-check that the candidate name is free across the WHOLE (org, root)
    // namespace before claiming it. Deterministic (stable order) and idempotent
    // (once unique, no row is a duplicate, so the loop renames nothing).
    //
    // Suffix placement matches the runtime helper (media-naming.ts):
    //   - "logo.png" → "logo (n).png" (before the final extension), where an
    //     extension is a dot with a non-empty basename before it AND a non-empty
    //     extension after it (finding #17: anchored so a dotfile like ".env"
    //     — dot at position 0 — or a trailing-dot "name." has the suffix
    //     APPENDED, exactly as the runtime `dot > 0 && dot < len-1` rule does,
    //     rather than mangling the leading/empty extension).
    await queryRunner.query(`
      DO $migrate$
      DECLARE
        dup RECORD;
        candidate text;
        base text;
        ext text;
        dot int;
        n int;
      BEGIN
        FOR dup IN
          SELECT m."id", m."organization_id", m."file_name"
          FROM (
            SELECT
              "id", "organization_id", "file_name",
              ROW_NUMBER() OVER (
                PARTITION BY "organization_id", "file_name"
                ORDER BY "created_at", "id"
              ) AS rn
            FROM "media_assets"
            WHERE "folder_id" IS NULL
          ) m
          WHERE m.rn > 1
          ORDER BY m."organization_id", m."file_name", m."id"
        LOOP
          -- Split basename / extension matching the runtime rule
          -- (dot > 0 AND dot < length-1). position() is 1-based, so strrpos>1.
          dot := length(dup."file_name") - position('.' in reverse(dup."file_name")) + 1;
          IF position('.' in reverse(dup."file_name")) > 0
             AND dot > 1
             AND dot < length(dup."file_name") THEN
            base := left(dup."file_name", dot - 1);
            ext := substring(dup."file_name" from dot);
          ELSE
            base := dup."file_name";
            ext := '';
          END IF;

          -- Find the smallest n (≥ 2) whose candidate is free across the whole
          -- (org, root) namespace — exactly the runtime suffix loop's invariant.
          n := 2;
          LOOP
            candidate := base || ' (' || n || ')' || ext;
            EXIT WHEN NOT EXISTS (
              SELECT 1 FROM "media_assets" x
              WHERE x."organization_id" = dup."organization_id"
                AND x."folder_id" IS NULL
                AND x."file_name" = candidate
            );
            n := n + 1;
          END LOOP;

          UPDATE "media_assets"
          SET "file_name" = candidate
          WHERE "id" = dup."id";
        END LOOP;
      END
      $migrate$;
    `);

    // ── 6. Move the checksum UNIQUE; add the COALESCE name index + FKs ──────
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP CONSTRAINT IF EXISTS "UQ_media_assets_org_checksum"`,
    );
    // (Some environments materialized the old constraint as an index, not a
    // table constraint — drop that shape too so the migration is portable.)
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_media_assets_org_checksum"`,
    );

    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_media_assets_org_folder_name" ` +
        `ON "media_assets" ("organization_id", COALESCE("folder_id", '${this.ROOT_SENTINEL}'::uuid), "file_name")`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_media_assets_content_id" ` +
        `ON "media_assets" ("content_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_media_assets_org_folder" ` +
        `ON "media_assets" ("organization_id", "folder_id")`,
    );

    await queryRunner.query(`
      ALTER TABLE "media_assets"
      ADD CONSTRAINT "FK_media_assets_folder" FOREIGN KEY ("folder_id")
        REFERENCES "media_folders"("id") ON DELETE SET NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "media_assets"
      ADD CONSTRAINT "FK_media_assets_content" FOREIGN KEY ("content_id")
        REFERENCES "media_contents"("id") ON DELETE RESTRICT
    `);

    // ── 7. Folder name uniqueness: close the root-level TOCTOU (finding #11) ──
    // The plain UNIQUE (organization_id, parent_id, name) on media_folders does
    // NOT catch a ROOT-level duplicate, because Postgres treats NULL parent_id
    // as distinct (NULL <> NULL), so two root folders named "Campaigns" don't
    // collide at the DB level — leaving only the in-service assertNameFree()
    // pre-check, which has a TOCTOU race under concurrent creates. Replace it
    // with a COALESCE-sentinel expression unique index (same trick the media
    // entry uses): COALESCE(parent_id, sentinel) makes NULL parents compare
    // equal, so root names are unique at the DB too, while nested names stay
    // covered. assertNameFree() remains as the friendly pre-check.
    await queryRunner.query(
      `ALTER TABLE "media_folders" DROP CONSTRAINT IF EXISTS "UQ_media_folders_org_parent_name"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_media_folders_org_parent_name"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_media_folders_org_parent_name_coalesce" ` +
        `ON "media_folders" ("organization_id", COALESCE("parent_id", '${this.ROOT_SENTINEL}'::uuid), "name")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Drop FKs + the new indexes first.
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP CONSTRAINT IF EXISTS "FK_media_assets_content"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP CONSTRAINT IF EXISTS "FK_media_assets_folder"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_media_assets_org_folder_name"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_media_assets_org_folder"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_media_assets_content_id"`);

    // Restore the org-checksum UNIQUE on media_assets. This only succeeds
    // because the blob backfill was a clean 1:1 of the per-entry checksum — no
    // two entries share a checksum within an org (the constraint that was just
    // moved guaranteed it; nothing in Phase 1 introduces a sharing entry, since
    // upload still dedups before the blob layer). If a Phase-2+ deployment has
    // since created two hard-links to one blob (same checksum, two entries) this
    // down() will fail loudly — which is correct: you cannot un-split a model
    // that now relies on the split. Restore is for an immediate Phase-1
    // rollback only.
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD CONSTRAINT "UQ_media_assets_org_checksum" ` +
        `UNIQUE ("organization_id", "checksum_sha256")`,
    );

    // Drop the new columns + tables.
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "content_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "folder_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "media_contents"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "media_folders"`);
  }
}
