import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Extend the `is_sample` flag to the two content tables onboarding's Vewport
 * self-showcase now also seeds: `media_assets` (the brand image library + the
 * demo video embed) and `video_walls` (the "Welcome video wall").
 *
 * Mirrors migration 1719600000000, which added `is_sample` to designs /
 * compositions / playlists / screens. Pure additive: NOT NULL DEFAULT false, so
 * every existing row reads as real content and is unaffected. The partial index
 * keeps the "count / clear samples" path cheap without bloating the common
 * is_sample=false working set.
 *
 * Sample media + walls are EXCLUDED from storage-usage totals (see
 * StorageUsageService.sumMediaBytes / sumVideoWallBytes) so the seeded showcase
 * never consumes the owner's Free-tier quota.
 */
export class SampleFlagMediaAndVideoWalls1719900000000
  implements MigrationInterface
{
  name = 'SampleFlagMediaAndVideoWalls1719900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['media_assets', 'video_walls']) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "is_sample" boolean NOT NULL DEFAULT false`,
      );
      await queryRunner.query(
        `CREATE INDEX IF NOT EXISTS "IDX_${table}_org_sample" ` +
          `ON "${table}" ("organization_id") WHERE "is_sample"`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['media_assets', 'video_walls']) {
      await queryRunner.query(`DROP INDEX IF EXISTS "IDX_${table}_org_sample"`);
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "is_sample"`,
      );
    }
  }
}
