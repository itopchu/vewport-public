import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Add the optional "business account" profile to organizations as a single
 * nullable JSONB column `business_profile` (billing email, VAT/tax id, legal
 * entity name, industry, company size, and postal address).
 *
 * Pure additive: one nullable column, no default. Every existing org reads back
 * `business_profile = NULL` (mapped to `businessProfile: null`) and is otherwise
 * unaffected — no backfill, no breaking change. JSONB so the whole profile is
 * one column rather than ~10 per-field columns; the shape is validated at the
 * API edge by BusinessProfileDto, not by the database.
 *
 * Idempotent both ways (IF NOT EXISTS / IF EXISTS), matching the additive-column
 * migrations that precede it.
 */
export class AddOrgBusinessProfile1720400000000 implements MigrationInterface {
  name = 'AddOrgBusinessProfile1720400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "business_profile" jsonb`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "business_profile"`,
    );
  }
}
