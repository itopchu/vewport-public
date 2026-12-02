import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 6.7 / Track B — Server-side image optimizer.
 *
 * Adds `optimized_variants` (jsonb, NULL by default) to `media_assets` so
 * the media worker can persist a manifest of webp + avif variants it
 * authored at fixed target widths (480 / 768 / 1280 / 1920).
 *
 * The column is intentionally NULL (not `'{}'::jsonb`) on rows that pre-date
 * the optimizer — the renderer's fallback path treats absence as "no
 * variants, serve the original `url`". A blank object would confuse
 * dashboards looking at `WHERE optimized_variants IS NOT NULL` to count
 * processed assets.
 *
 * Shape mirrors `OptimizedImageVariants` in `@vewport/shared-types`:
 *
 *   {
 *     "webp"?: { "480": "optimized/<id>/480w.webp", ... },
 *     "avif"?: { "480": "optimized/<id>/480w.avif", ... }
 *   }
 *
 * Existing non-image rows stay NULL — the worker's `optimizeImage` step is
 * gated on mime type and source width, so a re-process of, say, a video
 * asset is a no-op and never writes here.
 */
export class AddOptimizedVariants1715600000000 implements MigrationInterface {
  name = 'AddOptimizedVariants1715600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN "optimized_variants" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_assets" DROP COLUMN "optimized_variants"`,
    );
  }
}
