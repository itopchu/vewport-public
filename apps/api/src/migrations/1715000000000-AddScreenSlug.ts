import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session 6.1 follow-up — screens get a short human-readable slug used in
 * the player kiosk URL (e.g. `https://play.vewport.com/lobby-1-a7k3`)
 * in place of the full UUID. The slug lives in the URL path, so it must be
 * globally unique across the deployment.
 *
 * Slug shape: `<slugified-name>-<4 crockford base32 chars>`. The random
 * suffix makes renames + duplicate names collision-free without leaking
 * an enumerable counter. Slugs are stable — renaming a screen does NOT
 * regenerate the slug (existing kiosk URLs keep working).
 *
 * Backfill strategy for existing rows:
 *   - lowercase + collapse non-alphanumeric to `-` + trim + cap at 40 chars
 *   - fallback to `screen` if the result is empty
 *   - append `-` + first 4 hex chars of md5(id) for determinism
 * This runs as a single UPDATE, then NOT NULL + UNIQUE index are enforced.
 */
export class AddScreenSlug1715000000000 implements MigrationInterface {
  name = 'AddScreenSlug1715000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "screens"
      ADD COLUMN "slug" character varying(64) NULL
    `);

    await queryRunner.query(`
      UPDATE "screens"
      SET "slug" = (
        CASE
          WHEN length(trim(both '-' from regexp_replace(lower("name"), '[^a-z0-9]+', '-', 'g'))) = 0
            THEN 'screen'
          ELSE substring(
            trim(both '-' from regexp_replace(lower("name"), '[^a-z0-9]+', '-', 'g'))
            from 1 for 40
          )
        END
      ) || '-' || substring(md5("id"::text), 1, 4)
      WHERE "slug" IS NULL
    `);

    await queryRunner.query(`
      ALTER TABLE "screens"
      ALTER COLUMN "slug" SET NOT NULL
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_screens_slug" ON "screens" ("slug")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_screens_slug"`);
    await queryRunner.query(`ALTER TABLE "screens" DROP COLUMN IF EXISTS "slug"`);
  }
}
