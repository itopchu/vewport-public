import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PLAYLIST ADVANCE CONDITIONS — per-item advance configuration.
 *
 * Adds the `advance` JSONB column to `playlist_items` so an item can carry
 * an optional advance policy ({ mode, durationSeconds?, replays?, maxSeconds? }
 * — see {@link PlaylistItemAdvance}). The column is additive and nullable
 * (no default), so every existing item starts with a NULL advance and keeps
 * EXACTLY today's behaviour: advance after the resolved duration. No data
 * migration required — `null` is the legacy sentinel the resolver/player both
 * read as "duration mode".
 *
 * The `IF NOT EXISTS` / `IF EXISTS` guards make both directions idempotent.
 * Fully reversible — `down` drops the column.
 */
export class PlaylistItemAdvance1719000000000 implements MigrationInterface {
  name = 'PlaylistItemAdvance1719000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "playlist_items" ADD COLUMN IF NOT EXISTS "advance" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "playlist_items" DROP COLUMN IF EXISTS "advance"`,
    );
  }
}
