import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the `description` column to `notification_rules` — an optional
 * free-text note the operator writes to explain what the rule is for
 * ("Bakery storefront only", "Late-night lobby — Sam covers this").
 *
 * Strictly additive: nullable, no default, no backfill. Existing rules
 * stay with `description IS NULL`. The 1000-char cap matches the DTO's
 * `@MaxLength(1000)` so the database rejects oversized writes even if
 * the validation pipe is ever bypassed.
 *
 * Reversible.
 */
export class AddNotificationRuleDescription1716600000000
  implements MigrationInterface
{
  name = 'AddNotificationRuleDescription1716600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "notification_rules" ADD COLUMN "description" varchar(1000)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "notification_rules" DROP COLUMN IF EXISTS "description"`,
    );
  }
}
