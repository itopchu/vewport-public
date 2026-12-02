import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Video-wall "full fork", Phase 6 — backfill `video_walls.screen_bindings`
 * into first-class `video_wall_tiles` rows and retire the wall-bound screens.
 *
 * NO-COMPAT CUTOVER (owner-approved): a legacy wall panel is a `screens` row
 * (`owner_video_wall_id` set) plus a `ScreenBinding` JSONB entry on the wall.
 * Its stored player bundle has no `deviceKind:'tile'` and polls
 * `/player/config`, which 401s the moment the screen row is gone — copying the
 * device token onto the tile would NOT keep it alive. So this migration moves
 * GEOMETRY ONLY: every migrated tile starts `status='pairing'` with ALL
 * token/heartbeat columns NULL, and every physical panel must be re-paired
 * ONCE with a wall-native tile code. `migrated_from_screen_id` stamps
 * provenance (the entity reserves it for exactly this backfill).
 *
 * What `up()` does, in one transaction:
 *  1. Expands every non-empty `screen_bindings` array WITH ORDINALITY and
 *     LEFT-JOINs each entry's `screenId` to `screens`. Bindings whose screen
 *     no longer exists are SKIPPED (they were already broken) and counted in
 *     the summary log. Bindings whose screen is already stamped on an existing
 *     tile (`migrated_from_screen_id`) are SKIPPED too, so a resumed run never
 *     duplicates.
 *  2. Inserts one tile per surviving binding: name/slug/resolution/orientation
 *     copied from the screen, `aspect_w:aspect_h` = the gcd-reduced screen
 *     resolution, `viewport` (and optional `physical`) copied verbatim from
 *     the binding, `position_index` = ordinality-1. Tile slugs are globally
 *     unique, so on collision the slug retries deterministically with a
 *     `-m2`, `-m3`, … suffix (truncating the base to stay within 64 chars)
 *     rather than aborting the transaction.
 *  3. Deletes every wall-bound screen (`owner_video_wall_id IS NOT NULL`).
 *     All four FKs referencing `screens` — `play_events`,
 *     `screen_diagnostics`, `screen_group_members`, `screen_heartbeats` —
 *     are ON DELETE CASCADE (verified against pg_constraint and migrations
 *     1714000000000 / 1714700000000 / 1715300000000 / 1715910000000), so no
 *     dependent row orphans or blocks.
 *  4. Blanks `screen_bindings` to `[]` on every wall that had entries.
 *
 * IRREVERSIBILITY: `down()` deletes exactly the rows this backfill created
 * (`migrated_from_screen_id IS NOT NULL`, natively-created tiles untouched)
 * but CANNOT resurrect the deleted screens or the blanked bindings — the
 * screen rows (and their tokens) are gone for good. That is the accepted
 * no-compat consequence: reverting still leaves every legacy panel needing a
 * one-time re-pair.
 */

/** One expanded (wall × binding) row from the ordinality query. */
interface BindingRow {
  wall_id: string;
  organization_id: string;
  /** bigint → the pg driver returns it as a string. */
  ordinality: string;
  binding_screen_id: string | null;
  viewport: Record<string, unknown> | null;
  physical: Record<string, unknown> | null;
  screen_id: string | null;
  screen_name: string | null;
  screen_slug: string | null;
  resolution_w: number | null;
  resolution_h: number | null;
  orientation: string | null;
}

/** Existing tile state used for slug-collision + already-migrated guards. */
interface TileGuardRow {
  slug: string;
  migrated_from_screen_id: string | null;
}

const TILE_SLUG_MAX_LENGTH = 64;

/**
 * Row count from a `queryRunner.query()` result. TypeORM's Postgres runner
 * returns plain rows for SELECT but `[records, affectedCount]` for
 * UPDATE/DELETE (even with RETURNING), so a naive `.length` would always
 * report 2 — handle both shapes.
 */
function affectedCount(result: unknown): number {
  if (!Array.isArray(result)) {
    return 0;
  }
  if (
    result.length === 2 &&
    Array.isArray(result[0]) &&
    typeof result[1] === 'number'
  ) {
    return result[1];
  }
  return result.length;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x === 0 ? 1 : x;
}

/**
 * Deterministic slug de-duplication: try the screen slug verbatim, then
 * `-m2`, `-m3`, … (base truncated so the result stays ≤ 64 chars).
 */
function resolveSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) {
    return base;
  }
  for (let n = 2; ; n++) {
    const suffix = `-m${String(n)}`;
    const candidate =
      base.slice(0, TILE_SLUG_MAX_LENGTH - suffix.length) + suffix;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
}

export class BackfillScreenBindingsToTiles1722800000000
  implements MigrationInterface
{
  name = 'BackfillScreenBindingsToTiles1722800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Expand every binding of every wall that has any, joined to its
    //    screen. LEFT JOIN + ::text comparison so a dangling (or malformed)
    //    screenId yields a NULL screen instead of aborting.
    const rawRows: unknown = await queryRunner.query(`
      SELECT w."id"                       AS wall_id,
             w."organization_id"          AS organization_id,
             b.ord                        AS ordinality,
             b.binding ->> 'screenId'     AS binding_screen_id,
             b.binding -> 'viewport'      AS viewport,
             b.binding -> 'physical'      AS physical,
             s."id"                       AS screen_id,
             s."name"                     AS screen_name,
             s."slug"                     AS screen_slug,
             s."resolution_w"             AS resolution_w,
             s."resolution_h"             AS resolution_h,
             s."orientation"::text        AS orientation
        FROM "video_walls" w
        CROSS JOIN LATERAL jsonb_array_elements(w."screen_bindings")
          WITH ORDINALITY AS b(binding, ord)
        LEFT JOIN "screens" s ON s."id"::text = (b.binding ->> 'screenId')
       WHERE jsonb_array_length(w."screen_bindings") > 0
       ORDER BY w."id", b.ord
    `);
    const rows: BindingRow[] = Array.isArray(rawRows)
      ? (rawRows as BindingRow[])
      : [];

    // Guards: every existing tile slug (global unique) and every screen id
    // already migrated by a previous (partial) run.
    const rawGuards: unknown = await queryRunner.query(
      `SELECT "slug", "migrated_from_screen_id" FROM "video_wall_tiles"`,
    );
    const guards: TileGuardRow[] = Array.isArray(rawGuards)
      ? (rawGuards as TileGuardRow[])
      : [];
    const takenSlugs = new Set<string>(guards.map((g) => g.slug));
    const alreadyMigrated = new Set<string>(
      guards
        .map((g) => g.migrated_from_screen_id)
        .filter((id): id is string => id !== null),
    );

    // 2. One tile per surviving binding.
    let migrated = 0;
    let skippedDangling = 0;
    let skippedAlreadyMigrated = 0;
    for (const row of rows) {
      if (row.screen_id === null) {
        skippedDangling++;
        continue;
      }
      if (alreadyMigrated.has(row.screen_id)) {
        skippedAlreadyMigrated++;
        continue;
      }

      const resW = Math.max(1, Number(row.resolution_w ?? 1920));
      const resH = Math.max(1, Number(row.resolution_h ?? 1080));
      const divisor = gcd(resW, resH);
      const slug = resolveSlug(row.screen_slug ?? row.screen_id, takenSlugs);
      takenSlugs.add(slug);

      await queryRunner.query(
        `
        INSERT INTO "video_wall_tiles" (
          "video_wall_id", "organization_id", "name", "slug",
          "aspect_w", "aspect_h", "resolution_w", "resolution_h",
          "orientation", "viewport", "physical", "position_index",
          "status", "enabled",
          "created_by_user_id", "token_hash", "token_issued_at",
          "last_seen_at", "last_ip", "user_agent",
          "migrated_from_screen_id"
        ) VALUES (
          $1, $2, $3, $4,
          $5, $6, $7, $8,
          $9, $10::jsonb, $11::jsonb, $12,
          'pairing', true,
          NULL, NULL, NULL,
          NULL, NULL, NULL,
          $13
        )
        `,
        [
          row.wall_id,
          row.organization_id,
          row.screen_name ?? 'Migrated tile',
          slug,
          resW / divisor,
          resH / divisor,
          resW,
          resH,
          row.orientation ?? 'landscape',
          JSON.stringify(row.viewport ?? { x: 0, y: 0, w: resW, h: resH }),
          row.physical === null ? null : JSON.stringify(row.physical),
          Number(row.ordinality) - 1,
          row.screen_id,
        ],
      );
      migrated++;
    }

    // 3. Retire the wall-bound screens. Their player bundles cannot survive
    //    the cutover (no-compat, see docblock); all screens-referencing FKs
    //    cascade, so heartbeats/diagnostics/group-memberships/play-events go
    //    with them.
    const deletedScreens: unknown = await queryRunner.query(
      `DELETE FROM "screens" WHERE "owner_video_wall_id" IS NOT NULL RETURNING "id"`,
    );

    // 4. Blank the legacy binding arrays.
    const blankedWalls: unknown = await queryRunner.query(
      `UPDATE "video_walls"
          SET "screen_bindings" = '[]'::jsonb
        WHERE jsonb_array_length("screen_bindings") > 0
        RETURNING "id"`,
    );

    // eslint-disable-next-line no-console
    console.log(
      '[BackfillScreenBindingsToTiles1722800000000] migrated ' +
        String(migrated) +
        ' binding(s) into video_wall_tiles; skipped ' +
        String(skippedDangling) +
        ' dangling binding(s) (screen no longer exists) and ' +
        String(skippedAlreadyMigrated) +
        ' already-migrated binding(s); deleted ' +
        String(affectedCount(deletedScreens)) +
        ' wall-bound screen(s); blanked screen_bindings on ' +
        String(affectedCount(blankedWalls)) +
        ' wall(s). Migrated tiles start status=pairing — each panel must be re-paired once.',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Remove exactly the rows this backfill created; natively-created tiles
    // (migrated_from_screen_id IS NULL) are untouched. The deleted screens
    // and the blanked screen_bindings CANNOT be restored (owner-approved,
    // no-compat) — after a revert, legacy panels still need a re-pair.
    const deleted: unknown = await queryRunner.query(
      `DELETE FROM "video_wall_tiles"
        WHERE "migrated_from_screen_id" IS NOT NULL
        RETURNING "id"`,
    );
    // eslint-disable-next-line no-console
    console.log(
      '[BackfillScreenBindingsToTiles1722800000000] revert: deleted ' +
        String(affectedCount(deleted)) +
        ' migrated tile(s). Deleted screens/bindings are NOT resurrected.',
    );
  }
}
