import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Generic key→JSON store backing the super-admin console (owner-editable
 * platform config — starts with plan-limit overrides). Empty table =
 * no overrides = behaviour unchanged. Reversible.
 */
export class AddPlatformSettings1715890000000 implements MigrationInterface {
  name = 'AddPlatformSettings1715890000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "platform_settings" (
        "key" character varying(64) NOT NULL,
        "value" jsonb NOT NULL,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_platform_settings" PRIMARY KEY ("key")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "platform_settings"`);
  }
}
