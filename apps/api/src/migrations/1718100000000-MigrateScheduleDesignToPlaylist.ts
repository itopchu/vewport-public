import { Logger } from '@nestjs/common';
import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 7 — step 2 of 3 (drop-safety backfill).
 *
 * `ScheduleContentType.DESIGN` is being removed from the enum (only
 * PLAYLIST + LIVESTREAM remain). Every existing `schedules` row with
 * `content_type = 'design'` must be repointed at a Playlist that wraps the
 * design, so the resolver — which loses its design arm in this phase —
 * keeps resolving the same content.
 *
 * For each distinct design referenced by a design-typed schedule:
 *   1. find-or-create the shared `is_auto` Composition wrapping it (the
 *      same per-design wrapper CompositionsService.findOrCreateAutoForDesign
 *      / step-1 of this phase use — jsonb-containment dedup).
 *   2. maintain the Phase-6a `composition_design_refs` reverse-dep row.
 *   3. find-or-create ONE auto Playlist per design (sentinel
 *      `description = '__auto_schedule__'`, shared across every schedule
 *      that targeted that design), with a single item → the composition.
 * Then point each design schedule at that playlist and flip its
 * `content_type` to `'playlist'`.
 *
 * Idempotent + guarded: a schedule already flipped to `'playlist'` is not
 * matched; the composition / playlist / item / ref inserts are all dedup'd
 * (find-or-create or ON CONFLICT / NOT EXISTS). A re-run is a no-op.
 *
 * NOTE on enum: the `schedule_content_type_enum` Postgres type still
 * carries the `'design'` label after this migration (dropping a value from
 * a PG enum is destructive and not required — the application layer simply
 * stops emitting it). The down() therefore only repoints the schedules
 * back to their designs; the auto playlists/compositions are left in place
 * (the screen-auto-playlist down() and the generic auto-composition GC
 * already cover their removal where unreferenced). down() never throws.
 */
export class MigrateScheduleDesignToPlaylist1718100000000
  implements MigrationInterface
{
  name = 'MigrateScheduleDesignToPlaylist1718100000000';

  private readonly logger = new Logger(
    'MigrateScheduleDesignToPlaylist1718100000000',
  );

  public async up(queryRunner: QueryRunner): Promise<void> {
    const designSchedules = (await queryRunner.query(`
      SELECT s."id"              AS schedule_id,
             s."organization_id" AS org_id,
             s."content_id"      AS design_id
        FROM "schedules" s
       WHERE s."content_type" = 'design'
       ORDER BY s."content_id"
    `)) as Array<{
      schedule_id: string;
      org_id: string;
      design_id: string;
    }>;

    // Per-design dedup cache (design_id -> auto playlist id) so N schedules
    // on the same design share one playlist within this migration run.
    const playlistByDesign = new Map<string, string>();
    let migrated = 0;
    let skipped = 0;

    for (const row of designSchedules) {
      let playlistId = playlistByDesign.get(row.design_id);
      if (playlistId === undefined) {
        const resolvedPlaylist = await this.findOrCreateScheduleDesignPlaylist(
          queryRunner,
          row.org_id,
          row.design_id,
        );
        if (resolvedPlaylist === null) {
          this.logger.warn(
            'Skipping schedule ' +
              row.schedule_id +
              ': design ' +
              row.design_id +
              ' not resolvable (orphaned FK or no owner)',
          );
          skipped += 1;
          continue;
        }
        playlistId = resolvedPlaylist;
        playlistByDesign.set(row.design_id, playlistId);
      }

      await queryRunner.query(
        `UPDATE "schedules"
            SET "content_type" = 'playlist',
                "content_id" = $1
          WHERE "id" = $2
            AND "content_type" = 'design'`,
        [playlistId, row.schedule_id],
      );
      migrated += 1;
    }

    this.logger.log(
      'Migrated ' +
        String(migrated) +
        ' design schedule(s) to playlist content across ' +
        String(playlistByDesign.size) +
        ' distinct design(s); ' +
        String(skipped) +
        ' skipped.',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Repoint each auto-schedule playlist's schedules back to the wrapped
    // design and restore content_type='design'. We recover the design id
    // from the playlist's single item -> composition placement.
    const restored = (await queryRunner.query(`
      UPDATE "schedules" s
         SET "content_type" = 'design',
             "content_id" = sub.design_id
        FROM (
          SELECT p."id" AS playlist_id,
                 (c."placements" -> 0 -> 'content' ->> 'designId')::uuid AS design_id
            FROM "playlists" p
            JOIN "playlist_items" pi ON pi."playlist_id" = p."id"
            JOIN "compositions" c ON c."id" = pi."composition_id"
           WHERE p."description" = '__auto_schedule__'
             AND (c."placements" -> 0 -> 'content' ->> 'kind') = 'design'
        ) sub
       WHERE s."content_type" = 'playlist'
         AND s."content_id" = sub.playlist_id
      RETURNING s."id"
    `)) as unknown[];

    // GC this migration's own auto playlists + items now that no schedule
    // references them. Their (is_auto) compositions become unreferenced and
    // are swept by the screen-auto-playlist down()'s guarded composition GC,
    // which runs AFTER this one (reverts apply newest-first: drop → schedule
    // → screen). Deleting items first satisfies the FK.
    await queryRunner.query(`
      DELETE FROM "playlist_items" pi
       USING "playlists" p
       WHERE pi."playlist_id" = p."id"
         AND p."description" = '__auto_schedule__'
    `);
    await queryRunner.query(`
      DELETE FROM "playlists" p
       WHERE p."description" = '__auto_schedule__'
    `);

    this.logger.log(
      'Reverted ' +
        String(Array.isArray(restored) ? restored.length : 0) +
        ' schedule(s) back to design content and removed the auto schedule ' +
        'playlists (their compositions are GC-swept by the screen down()).',
    );
  }

  /**
   * Find-or-create the shared per-design auto Playlist used by schedules.
   * Returns null when the design is gone or the org has no owner.
   */
  private async findOrCreateScheduleDesignPlaylist(
    queryRunner: QueryRunner,
    orgId: string,
    designId: string,
  ): Promise<string | null> {
    const designRows = (await queryRunner.query(
      `SELECT "name", "width", "height", "created_by_id"
         FROM "designs"
        WHERE "id" = $1 AND "organization_id" = $2`,
      [designId, orgId],
    )) as Array<{
      name: string;
      width: number;
      height: number;
      created_by_id: string | null;
    }>;
    const design = designRows[0];
    if (!design) return null;

    const ownerId = await this.resolveOwner(
      queryRunner,
      orgId,
      design.created_by_id,
    );
    if (ownerId === null) return null;

    // Find-or-create the design's auto composition (shared with step-1).
    const compositionId = await this.findOrCreateDesignComposition(
      queryRunner,
      orgId,
      designId,
      design.name,
      design.width,
      design.height,
      design.created_by_id,
    );
    await queryRunner.query(
      `INSERT INTO "composition_design_refs" ("composition_id", "design_id")
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [compositionId, designId],
    );

    // Reuse an existing schedule auto playlist that already wraps this
    // composition, else create one.
    const existing = (await queryRunner.query(
      `SELECT p."id"
         FROM "playlists" p
         JOIN "playlist_items" pi ON pi."playlist_id" = p."id"
        WHERE p."organization_id" = $1
          AND p."description" = '__auto_schedule__'
          AND pi."composition_id" = $2
        LIMIT 1`,
      [orgId, compositionId],
    )) as Array<{ id: string }>;
    if (existing[0]) return existing[0].id;

    const created = (await queryRunner.query(
      `INSERT INTO "playlists" (
         "id", "organization_id", "created_by_user_id", "name", "description",
         "item_count", "total_duration_seconds", "created_at", "updated_at"
       ) VALUES (
         uuid_generate_v4(), $1, $2, $3, '__auto_schedule__',
         0, 0, now(), now()
       )
       RETURNING "id"`,
      [orgId, ownerId, this.truncate('[auto] ' + design.name, 255)],
    )) as Array<{ id: string }>;
    const playlistId = created[0].id;

    await queryRunner.query(
      `INSERT INTO "playlist_items" (
         "id", "playlist_id", "design_id", "composition_id",
         "position", "duration_seconds_override", "transition_override",
         "created_at", "updated_at"
       )
       SELECT uuid_generate_v4(), $1, NULL, $2, 0, NULL, NULL, now(), now()
        WHERE NOT EXISTS (
          SELECT 1 FROM "playlist_items" WHERE "playlist_id" = $1
        )`,
      [playlistId, compositionId],
    );
    await this.recomputePlaylistTotals(queryRunner, playlistId);

    return playlistId;
  }

  private async resolveOwner(
    queryRunner: QueryRunner,
    orgId: string,
    designCreatorId: string | null,
  ): Promise<string | null> {
    if (designCreatorId !== null) return designCreatorId;
    const ownerRows = (await queryRunner.query(
      `SELECT "user_id" AS owner
         FROM "memberships"
        WHERE "organization_id" = $1
          AND "role" = 'owner'
          AND "is_active" = true
        ORDER BY "created_at" ASC
        LIMIT 1`,
      [orgId],
    )) as Array<{ owner: string }>;
    return ownerRows[0]?.owner ?? null;
  }

  private async findOrCreateDesignComposition(
    queryRunner: QueryRunner,
    orgId: string,
    designId: string,
    name: string,
    width: number,
    height: number,
    createdById: string | null,
  ): Promise<string> {
    const existing = (await queryRunner.query(
      `SELECT c."id"
         FROM "compositions" c
        WHERE c."organization_id" = $1
          AND c."is_auto" = true
          AND jsonb_array_length(c."placements") = 1
          AND c."placements" @> CAST($2 AS jsonb)
        LIMIT 1`,
      [orgId, JSON.stringify([{ content: { kind: 'design', designId } }])],
    )) as Array<{ id: string }>;
    if (existing[0]) return existing[0].id;

    const created = (await queryRunner.query(
      `INSERT INTO "compositions" (
         "id", "organization_id", "name", "description",
         "canvas_w", "canvas_h", "background_color", "placements",
         "thumbnail_url", "status", "current_version", "is_auto",
         "created_by_id", "last_edited_by_id", "created_at", "updated_at"
       ) VALUES (
         uuid_generate_v4(), $1, $2, NULL,
         $3::int, $4::int, NULL,
         jsonb_build_array(jsonb_build_object(
           'id', replace(uuid_generate_v4()::text, '-', ''),
           'transform', jsonb_build_object('x', 0, 'y', 0, 'w', $3::int, 'h', $4::int, 'zIndex', 0),
           'content', jsonb_build_object('kind', 'design', 'designId', $5::text),
           'fitMode', 'contain',
           'opacity', 1
         )),
         NULL, 'published'::"public"."composition_status_enum", 1, true,
         $6, $6, now(), now()
       )
       RETURNING "id"`,
      [orgId, name, width, height, designId, createdById],
    )) as Array<{ id: string }>;
    return created[0].id;
  }

  private async recomputePlaylistTotals(
    queryRunner: QueryRunner,
    playlistId: string,
  ): Promise<void> {
    await queryRunner.query(
      `UPDATE "playlists" p
          SET "item_count" = agg.cnt,
              "total_duration_seconds" = agg.total,
              "updated_at" = now()
         FROM (
           SELECT COUNT(*)::int AS cnt,
                  COALESCE(SUM(
                    CASE
                      WHEN pi."duration_seconds_override" IS NOT NULL
                           AND pi."duration_seconds_override" > 0
                        THEN pi."duration_seconds_override"
                      ELSE COALESCE((p2."defaults" ->> 'itemDurationSeconds')::int, 10)
                    END
                  ), 0)::int AS total
             FROM "playlist_items" pi
             JOIN "playlists" p2 ON p2."id" = pi."playlist_id"
            WHERE pi."playlist_id" = $1
         ) agg
        WHERE p."id" = $1`,
      [playlistId],
    );
  }

  private truncate(value: string, max: number): string {
    return value.length > max ? value.slice(0, max) : value;
  }
}
