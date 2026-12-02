import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * SOUND vertical — composition-level background audio track.
 *
 * Adds the `audio_track` JSONB column to the `compositions` table so a
 * composition can carry an optional background audio bed (a reference to an
 * AUDIO media asset + volume + loop). The column is additive and nullable
 * (no default), so every existing composition starts with a NULL track and
 * remains silent — exactly today's behaviour. No data migration required.
 *
 * Per-placement video `muted` / `volume` need NO migration: placements are
 * stored inside the existing `placements` JSONB array, so adding optional
 * fields to each entry is a pure shape extension with no DDL.
 *
 * The `IF NOT EXISTS` / `IF EXISTS` guards make both directions idempotent.
 * Fully reversible — `down` drops the column.
 */
export class CompositionAudioTrack1718900000000 implements MigrationInterface {
  name = 'CompositionAudioTrack1718900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "compositions" ADD COLUMN IF NOT EXISTS "audio_track" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "compositions" DROP COLUMN IF EXISTS "audio_track"`,
    );
  }
}
