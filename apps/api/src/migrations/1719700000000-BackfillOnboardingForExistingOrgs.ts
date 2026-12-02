import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Mark every EXISTING org that has already authored real content as
 * "onboarding completed", so the first-run welcome dialog only fires for
 * genuine newcomers.
 *
 * Without this, the additive onboarding column (1719600000000) leaves every
 * pre-existing org with `onboarding_completed_at = NULL`, which the web
 * launcher reads as "not onboarded" — nagging established beta orgs with the
 * welcome questionnaire on their next login. An org that has authored a real
 * (non-sample) design / screen / playlist is demonstrably past onboarding, so
 * we stamp it complete. Empty orgs stay NULL and DO see the welcome — that is
 * the desired behaviour (they are effectively newcomers).
 *
 * Idempotent: only touches rows still NULL, and only considers `is_sample =
 * false` content so a half-seeded org is never mistaken for an established one.
 * Runs after 1719600000000 (which adds the columns + the is_sample flags).
 */
export class BackfillOnboardingForExistingOrgs1719700000000
  implements MigrationInterface
{
  name = 'BackfillOnboardingForExistingOrgs1719700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "organizations" o
         SET "onboarding_completed_at" = now()
       WHERE o."onboarding_completed_at" IS NULL
         AND (
           EXISTS (SELECT 1 FROM "designs"   d WHERE d."organization_id" = o."id" AND d."is_sample" = false)
           OR EXISTS (SELECT 1 FROM "screens"   s WHERE s."organization_id" = o."id" AND s."is_sample" = false)
           OR EXISTS (SELECT 1 FROM "playlists" p WHERE p."organization_id" = o."id" AND p."is_sample" = false)
         )
    `);
  }

  public async down(): Promise<void> {
    // No-op: a data backfill cannot be reliably reversed (we cannot tell which
    // rows were NULL before). Harmless to leave stamped — an onboarded org
    // simply never sees the welcome, which is the steady-state intent anyway.
  }
}
