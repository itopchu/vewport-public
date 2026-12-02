import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * First-run onboarding + tailored sample workspace.
 *
 *  - organizations: `onboarding_completed_at`, `onboarding_profile` (the three
 *    welcome answers), `sample_content_seeded_at`.
 *  - designs / compositions / playlists / screens: `is_sample` boolean. Seeded
 *    onboarding content carries true; everything the user authors stays false.
 *
 * Pure additive. Every column is nullable or NOT NULL DEFAULT false, so every
 * existing row is unaffected (existing orgs read as "not onboarded" — the
 * welcome dialog only fires for OWNERs whose org has NULL completed_at; the
 * launcher additionally suppresses it for orgs that already have content, so
 * established orgs are never nagged). The four partial indexes make the
 * "count / clear samples" path cheap without bloating the common is_sample=false
 * working set.
 */
export class OnboardingAndSampleContent1719600000000
  implements MigrationInterface
{
  name = 'OnboardingAndSampleContent1719600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ── organizations: onboarding state ──────────────────────────────────────
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "onboarding_completed_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "onboarding_profile" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "sample_content_seeded_at" TIMESTAMP WITH TIME ZONE`,
    );

    // ── content tables: is_sample flag + partial index ───────────────────────
    for (const table of ['designs', 'compositions', 'playlists', 'screens']) {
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
    for (const table of ['designs', 'compositions', 'playlists', 'screens']) {
      await queryRunner.query(`DROP INDEX IF EXISTS "IDX_${table}_org_sample"`);
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "is_sample"`,
      );
    }
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "sample_content_seeded_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "onboarding_profile"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "onboarding_completed_at"`,
    );
  }
}
