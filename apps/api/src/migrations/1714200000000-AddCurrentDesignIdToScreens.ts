import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCurrentDesignIdToScreens1714200000000
  implements MigrationInterface
{
  name = 'AddCurrentDesignIdToScreens1714200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "screens"
      ADD COLUMN "current_design_id" uuid
    `);

    await queryRunner.query(`
      ALTER TABLE "screens"
      ADD CONSTRAINT "FK_screens_current_design_id"
      FOREIGN KEY ("current_design_id")
      REFERENCES "designs"("id")
      ON DELETE SET NULL
    `);

    await queryRunner.query(`
      CREATE INDEX "IDX_screens_current_design_id"
      ON "screens" ("current_design_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_screens_current_design_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP CONSTRAINT IF EXISTS "FK_screens_current_design_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "current_design_id"`,
    );
  }
}
