import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Growth foundation — attribution, email consent, and the referral loop.
 *
 * Shared schema consumed by two tracks: marketing/measurement (CAC-by-channel)
 * and growth-loops (lifecycle email + referrals). Built as ONE additive,
 * idempotent migration so it can land before either track ships.
 *
 *  - organizations: `attribution` (first-touch utm/referrer blob), a unique
 *    `referral_code`, `referred_by_org_id`, `last_active_at` (dormancy signal),
 *    and `activation_milestone_at` (the once-stamped "first real screen
 *    playing real content" instant that gates referral rewards + feature-edu).
 *  - users: marketing-email consent state (`marketing_consent_at` /
 *    `_source` / `marketing_unsubscribed_at` / `lifecycle_email_paused_until`)
 *    and a per-category `email_prefs` map. Consent lives on the USER (the GDPR
 *    data subject), not the org.
 *  - lifecycle_sends: the fire-once + frequency-cap ledger. UNIQUE
 *    (user_id, campaign_key) guarantees a campaign is sent at most once; the
 *    (user_id, sent_at) index backs the 72h frequency cap.
 *  - signup_attributions: an immutable per-signup attribution row (the join
 *    target for both channel analytics and referral attribution).
 *  - referrals: one row per referred org (UNIQUE referred_org_id = an org can
 *    be referred only once), tracking status → reward.
 *
 * Pure additive: every column is nullable or has a DEFAULT, every table is new.
 * `status` / `marketing_consent_source` are plain varchars (not PG enums) so the
 * closed sets can evolve without an `ALTER TYPE`. Mirrors the conventions in
 * 1719400000000-CreatePlatformAuditLog and 1719600000000-OnboardingAndSampleContent.
 */
export class GrowthAttributionAndConsent1719800000000
  implements MigrationInterface
{
  name = 'GrowthAttributionAndConsent1719800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ── organizations: attribution + referral + growth signals ───────────────
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "attribution" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "referral_code" character varying(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "referred_by_org_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "last_active_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "activation_milestone_at" TIMESTAMP WITH TIME ZONE`,
    );
    // Partial unique index → multiple NULLs allowed, codes unique once minted.
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_organizations_referral_code" ` +
        `ON "organizations" ("referral_code") WHERE "referral_code" IS NOT NULL`,
    );
    // Expression index for channel rollups (group by attribution->>'utm_source').
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_organizations_attr_source" ` +
        `ON "organizations" (("attribution"->>'utm_source'))`,
    );

    // ── users: marketing-email consent + preferences ─────────────────────────
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "marketing_consent_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "marketing_consent_source" character varying(40)`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "marketing_unsubscribed_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "lifecycle_email_paused_until" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email_prefs" jsonb NOT NULL DEFAULT '{}'::jsonb`,
    );

    // ── lifecycle_sends: fire-once + frequency-cap ledger ────────────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "lifecycle_sends" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "campaign_key" character varying(64) NOT NULL,
        "channel" character varying(20) NOT NULL DEFAULT 'email',
        "idempotency_key" character varying(128) NULL,
        "sent_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_lifecycle_sends" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_lifecycle_sends_user_campaign" ` +
        `ON "lifecycle_sends" ("user_id", "campaign_key")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_lifecycle_sends_user_sent" ` +
        `ON "lifecycle_sends" ("user_id", "sent_at")`,
    );

    // ── signup_attributions: immutable per-signup attribution row ────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "signup_attributions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NULL,
        "organization_id" uuid NULL,
        "utm_source" character varying(255) NULL,
        "utm_medium" character varying(255) NULL,
        "utm_campaign" character varying(255) NULL,
        "utm_term" character varying(255) NULL,
        "utm_content" character varying(255) NULL,
        "referrer" text NULL,
        "landing_path" character varying(2048) NULL,
        "gclid" character varying(255) NULL,
        "fbclid" character varying(255) NULL,
        "referral_code" character varying(16) NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_signup_attributions" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_signup_attributions_org" ` +
        `ON "signup_attributions" ("organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_signup_attributions_source" ` +
        `ON "signup_attributions" ("utm_source")`,
    );

    // ── referrals: one row per referred org (anti-abuse uniqueness) ──────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "referrals" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "referrer_org_id" uuid NOT NULL,
        "referred_org_id" uuid NOT NULL,
        "referred_user_id" uuid NULL,
        "code" character varying(16) NOT NULL,
        "status" character varying(16) NOT NULL DEFAULT 'pending',
        "qualified_at" TIMESTAMP WITH TIME ZONE NULL,
        "rewarded_at" TIMESTAMP WITH TIME ZONE NULL,
        "reward" jsonb NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_referrals" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_referrals_referred_org" ` +
        `ON "referrals" ("referred_org_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_referrals_referrer" ` +
        `ON "referrals" ("referrer_org_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_referrals_code" ON "referrals" ("code")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // referrals
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_referrals_code"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_referrals_referrer"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_referrals_referred_org"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "referrals"`);

    // signup_attributions
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_signup_attributions_source"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_signup_attributions_org"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "signup_attributions"`);

    // lifecycle_sends
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_lifecycle_sends_user_sent"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_lifecycle_sends_user_campaign"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "lifecycle_sends"`);

    // users
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "email_prefs"`);
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "lifecycle_email_paused_until"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "marketing_unsubscribed_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "marketing_consent_source"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "marketing_consent_at"`,
    );

    // organizations
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_organizations_attr_source"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_organizations_referral_code"`);
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "activation_milestone_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "last_active_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "referred_by_org_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "referral_code"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "attribution"`,
    );
  }
}
