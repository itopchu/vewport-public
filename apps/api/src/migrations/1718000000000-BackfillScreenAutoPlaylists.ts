import { Logger } from '@nestjs/common';
import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 7 — step 1 of 3 (drop-safety backfill).
 *
 * Before the legacy direct-content columns (`screens.current_design_id`,
 * `screens.current_livestream_url`, `playlist_items.design_id`) can be
 * dropped, every screen that resolves content through one of those slots
 * must be migrated to resolve through a Playlist instead. After this
 * migration the only content sources are: emergency override, active
 * schedule, video wall, or `current_playlist_id`.
 *
 * For every screen with `current_playlist_id IS NULL` AND
 * (`current_design_id IS NOT NULL` OR `current_livestream_url IS NOT NULL`):
 *
 *   DESIGN case:
 *     1. find-or-create an `is_auto` Composition that wraps the design in a
 *        single full-bleed `{kind:'design',designId}` placement (mirrors
 *        CompositionsService.findOrCreateAutoForDesign / the Phase-3
 *        backfill — one shared wrapper per design, jsonb-containment
 *        dedup'd). Canvas = the design's dimensions.
 *     2. maintain the Phase-6a reverse-dep row (`composition_design_refs`)
 *        so design edits keep fanning out live to the new screen path.
 *     3. create a one-item auto Playlist whose single item points at that
 *        composition, then set `current_playlist_id`.
 *
 *   LIVESTREAM case:
 *     1. create an `is_auto` Composition holding one `{kind:'livestream',
 *        url}` placement (fitMode `cover`, canvas = the screen resolution).
 *        A livestream needs no reverse-dep row (no design/media target).
 *     2. create a one-item auto Playlist → it; set `current_playlist_id`.
 *        NOTE: a normal livestream keeps NORMAL precedence — it is NOT
 *        routed to `emergency_override_url` (that is the priority-0 panic
 *        lever, reserved).
 *
 * Auto-created Playlists are marked with `description = '__auto_screen__'`
 * (Playlists have no `is_auto`/`slug` column) so the down() and any re-run
 * can recognise and skip them. The Composition wrappers are `is_auto=true`
 * (same as the Phase-3 / addItem convention).
 *
 * Idempotent: a screen that already has `current_playlist_id` is skipped;
 * the composition find-or-create uses jsonb containment; the playlist /
 * item / ref inserts are all guarded by NOT EXISTS. A re-run is a no-op.
 *
 * Reversible: `down()` detaches the screens, deletes the auto playlists +
 * items it created, and removes the now-unreferenced auto compositions.
 * The original `current_design_id` / `current_livestream_url` values are
 * still on the screen rows (this migration only SETS `current_playlist_id`,
 * never clears the legacy columns — that is the drop migration's job), so
 * the reverse is faithful. It is best-effort and never throws.
 */
export class BackfillScreenAutoPlaylists1718000000000
  implements MigrationInterface
{
  name = 'BackfillScreenAutoPlaylists1718000000000';

  private readonly logger = new Logger(
    'BackfillScreenAutoPlaylists1718000000000',
  );

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Pull every screen still bound to a legacy direct-content slot with
    // no playlist yet. Tenant context (org) travels on each row.
    const screens = (await queryRunner.query(`
      SELECT s."id"                    AS screen_id,
             s."organization_id"       AS org_id,
             s."name"                  AS screen_name,
             s."resolution_w"          AS res_w,
             s."resolution_h"          AS res_h,
             s."created_by_user_id"    AS screen_owner_id,
             s."current_design_id"     AS design_id,
             s."current_livestream_url" AS livestream_url
        FROM "screens" s
       WHERE s."current_playlist_id" IS NULL
         AND (s."current_design_id" IS NOT NULL
              OR s."current_livestream_url" IS NOT NULL)
       ORDER BY s."id"
    `)) as Array<{
      screen_id: string;
      org_id: string;
      screen_name: string;
      res_w: number;
      res_h: number;
      screen_owner_id: string | null;
      design_id: string | null;
      livestream_url: string | null;
    }>;

    let designScreens = 0;
    let livestreamScreens = 0;
    let skipped = 0;

    for (const row of screens) {
      // Resolve a NOT-NULL owner for the playlist. Best source for the
      // screen's content owner, then the design's creator, then any active
      // org OWNER. If none can be found (degenerate org with no owner) we
      // skip rather than violate the NOT NULL constraint.
      const ownerId = await this.resolveOwner(
        queryRunner,
        row.org_id,
        row.screen_owner_id,
        row.design_id,
      );
      if (ownerId === null) {
        this.logger.warn(
          'Skipping screen ' +
            row.screen_id +
            ': no resolvable playlist owner in org ' +
            row.org_id,
        );
        skipped += 1;
        continue;
      }

      let compositionId: string;
      if (row.design_id !== null) {
        const wrap = await this.findOrCreateDesignComposition(
          queryRunner,
          row.org_id,
          row.design_id,
        );
        if (wrap === null) {
          // Design vanished (FK orphan) — nothing to wrap; leave the screen
          // untouched so the drop migration's CASCADE handling is the only
          // thing that touches the orphan.
          this.logger.warn(
            'Skipping screen ' +
              row.screen_id +
              ': current_design_id ' +
              String(row.design_id) +
              ' no longer exists',
          );
          skipped += 1;
          continue;
        }
        compositionId = wrap;
        // Maintain the Phase-6a reverse-dep index for the (composition,
        // design) pair so design edits keep fanning out to this screen.
        await queryRunner.query(
          `INSERT INTO "composition_design_refs" ("composition_id", "design_id")
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [compositionId, row.design_id],
        );
        designScreens += 1;
      } else {
        // Livestream case — current_livestream_url is guaranteed non-null
        // here by the WHERE clause above (design_id was null).
        compositionId = await this.createLivestreamComposition(
          queryRunner,
          row.org_id,
          ownerId,
          row.livestream_url as string,
          row.res_w,
          row.res_h,
        );
        livestreamScreens += 1;
      }

      const playlistId = await this.createAutoPlaylist(
        queryRunner,
        row.org_id,
        ownerId,
        row.screen_name,
      );
      await this.createPlaylistItem(queryRunner, playlistId, compositionId);
      await this.recomputePlaylistTotals(queryRunner, playlistId);

      await queryRunner.query(
        `UPDATE "screens"
            SET "current_playlist_id" = $1
          WHERE "id" = $2
            AND "current_playlist_id" IS NULL`,
        [playlistId, row.screen_id],
      );
    }

    this.logger.log(
      'Backfilled screen auto-playlists: ' +
        String(designScreens) +
        ' design screen(s), ' +
        String(livestreamScreens) +
        ' livestream screen(s), ' +
        String(skipped) +
        ' skipped (no owner / orphaned design).',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Detach every screen from an auto-created playlist (those carry the
    // sentinel description), delete the auto playlists + their items, then
    // drop the now-unreferenced auto compositions this backfill created.
    // The legacy current_design_id / current_livestream_url values are
    // still on the screen rows, so resolution reverts cleanly.
    const detached = (await queryRunner.query(`
      UPDATE "screens" s
         SET "current_playlist_id" = NULL
        FROM "playlists" p
       WHERE s."current_playlist_id" = p."id"
         AND p."description" = '__auto_screen__'
      RETURNING s."id"
    `)) as unknown[];

    // Items first (FK), then the auto playlists.
    await queryRunner.query(`
      DELETE FROM "playlist_items" pi
       USING "playlists" p
       WHERE pi."playlist_id" = p."id"
         AND p."description" = '__auto_screen__'
    `);
    await queryRunner.query(`
      DELETE FROM "playlists" p
       WHERE p."description" = '__auto_screen__'
    `);

    // Auto compositions that no other playlist item references can go. The
    // design_refs rows cascade-delete with the composition.
    await queryRunner.query(`
      DELETE FROM "compositions" c
       WHERE c."is_auto" = true
         AND NOT EXISTS (
           SELECT 1 FROM "playlist_items" pi WHERE pi."composition_id" = c."id"
         )
    `);

    this.logger.log(
      'Reverted screen auto-playlists: detached ' +
        String(Array.isArray(detached) ? detached.length : 0) +
        ' screen(s) and removed their auto playlists/compositions.',
    );
  }

  /**
   * NOT-NULL playlist owner resolution: screen owner → design creator →
   * any active org OWNER. Returns null only when the org has no owner at
   * all (degenerate — caller skips the screen).
   */
  private async resolveOwner(
    queryRunner: QueryRunner,
    orgId: string,
    screenOwnerId: string | null,
    designId: string | null,
  ): Promise<string | null> {
    if (screenOwnerId !== null) return screenOwnerId;

    if (designId !== null) {
      const designRows = (await queryRunner.query(
        `SELECT "created_by_id" AS owner FROM "designs" WHERE "id" = $1`,
        [designId],
      )) as Array<{ owner: string | null }>;
      const designOwner = designRows[0]?.owner ?? null;
      if (designOwner !== null) return designOwner;
    }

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

  /**
   * Find-or-create the shared `is_auto` composition wrapping a design.
   * Returns null when the design no longer exists. Mirrors
   * CompositionsService.findOrCreateAutoForDesign exactly (jsonb-containment
   * dedup; canvas = design dims; one full-bleed `contain` design placement).
   */
  private async findOrCreateDesignComposition(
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

    const existing = (await queryRunner.query(
      `SELECT c."id"
         FROM "compositions" c
        WHERE c."organization_id" = $1
          AND c."is_auto" = true
          AND jsonb_array_length(c."placements") = 1
          AND c."placements" @> CAST($2 AS jsonb)
        LIMIT 1`,
      [
        orgId,
        JSON.stringify([{ content: { kind: 'design', designId } }]),
      ],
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
      [orgId, design.name, design.width, design.height, designId, design.created_by_id],
    )) as Array<{ id: string }>;
    return created[0].id;
  }

  /**
   * Create an `is_auto` composition holding one full-bleed livestream
   * placement. Canvas = the screen resolution (livestream is full-screen).
   */
  private async createLivestreamComposition(
    queryRunner: QueryRunner,
    orgId: string,
    ownerId: string,
    url: string,
    resW: number,
    resH: number,
  ): Promise<string> {
    const created = (await queryRunner.query(
      `INSERT INTO "compositions" (
         "id", "organization_id", "name", "description",
         "canvas_w", "canvas_h", "background_color", "placements",
         "thumbnail_url", "status", "current_version", "is_auto",
         "created_by_id", "last_edited_by_id", "created_at", "updated_at"
       ) VALUES (
         uuid_generate_v4(), $1, 'Livestream', NULL,
         $2::int, $3::int, NULL,
         jsonb_build_array(jsonb_build_object(
           'id', replace(uuid_generate_v4()::text, '-', ''),
           'transform', jsonb_build_object('x', 0, 'y', 0, 'w', $2::int, 'h', $3::int, 'zIndex', 0),
           'content', jsonb_build_object('kind', 'livestream', 'url', $4::text),
           'fitMode', 'cover',
           'opacity', 1
         )),
         NULL, 'published'::"public"."composition_status_enum", 1, true,
         $5, $5, now(), now()
       )
       RETURNING "id"`,
      [orgId, resW, resH, url, ownerId],
    )) as Array<{ id: string }>;
    return created[0].id;
  }

  /** Create a one-item auto Playlist (sentinel description) and return its id. */
  private async createAutoPlaylist(
    queryRunner: QueryRunner,
    orgId: string,
    ownerId: string,
    screenName: string,
  ): Promise<string> {
    const created = (await queryRunner.query(
      `INSERT INTO "playlists" (
         "id", "organization_id", "created_by_user_id", "name", "description",
         "item_count", "total_duration_seconds", "created_at", "updated_at"
       ) VALUES (
         uuid_generate_v4(), $1, $2, $3, '__auto_screen__',
         0, 0, now(), now()
       )
       RETURNING "id"`,
      [orgId, ownerId, this.truncate('[auto] ' + screenName, 255)],
    )) as Array<{ id: string }>;
    return created[0].id;
  }

  /** Create the playlist's single item pointing at the composition. */
  private async createPlaylistItem(
    queryRunner: QueryRunner,
    playlistId: string,
    compositionId: string,
  ): Promise<void> {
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
  }

  /** Mirror PlaylistsService.recomputeTotals so the denormalized counters
   *  on the auto playlist are correct (uses the playlist's default item
   *  duration when an item has no override). */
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
