import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Make `video_wall_tiles.token_hash` UNIQUE (partial, `WHERE token_hash IS NOT
 * NULL`) — the video-wall "full fork" hardening for Phase 4 (wall-native WS
 * auth).
 *
 * WHY: a device token hash is the sole handle the WS gateway + the HTTP
 * `TileTokenGuard` resolve a paired tile by (`findOne({ where: { tokenHash } })`).
 * `screens.token_hash` carries a GLOBAL UNIQUE index, so a hash pins EXACTLY one
 * screen; the tile table shipped (migration `1722600000000`) with only a
 * NON-unique partial index, so there was no DB-level guarantee that a hash maps
 * to a single tile. A SHA-256 collision on a 32-byte random token is
 * cryptographically impossible, but the missing constraint left tiles weaker
 * than screens against a data-integrity fault (a botched backup restore, a
 * duplicated row). This brings tiles to parity with screens: the DB now REFUSES
 * a second row with the same non-null `token_hash`, so the lookup can never
 * resolve an ambiguous tile.
 *
 * The index is a PARTIAL unique index (`WHERE token_hash IS NOT NULL`) so the
 * many unpaired tiles (all `token_hash NULL`) don't collide on NULL and don't
 * pay for the index until they pair — mirroring the original partial index.
 *
 * Reversible: `down` restores the original non-unique partial index verbatim, so
 * the schema round-trips exactly to the `1722600000000` shape.
 */
export class UniqueVideoWallTileTokenHash1722700000000
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    // Replace the non-unique partial index with a UNIQUE partial one. Named
    // `UQ_...` to match the `screens` convention (`UQ_screens_token_hash`).
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_video_wall_tiles_token_hash"`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_video_wall_tiles_token_hash"
        ON "video_wall_tiles" ("token_hash")
        WHERE "token_hash" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_video_wall_tiles_token_hash"`,
    );
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_video_wall_tiles_token_hash"
        ON "video_wall_tiles" ("token_hash")
        WHERE "token_hash" IS NOT NULL
    `);
  }
}
