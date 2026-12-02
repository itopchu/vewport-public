import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Player crash diagnostics — creates the `screen_diagnostics` table that
 * backs the "Recent issues" panel on the screen-detail page.
 *
 * Each row is one structured failure (or recovery) report POSTed by the
 * player to `POST /v1/screens/:id/diagnostics`. The service prunes the
 * trail to the newest 50 rows per screen on every insert, so the table
 * stays bounded without a background worker.
 *
 * Design notes:
 *   - Primary key is a uuid (not (screen_id, created_at)) so two failures
 *     reported within the same millisecond don't collide.
 *   - ON DELETE CASCADE on `screen_id` so deleting a screen wipes its
 *     diagnostics trail; `organization_id` carries no FK of its own — it
 *     is denormalized from the screen for the tenant-scoped read query.
 *   - Composite index (screen_id, created_at DESC) covers both hot query
 *     shapes: the dashboard "newest 20 for a screen" read and the
 *     per-insert prune that finds rows beyond the newest 50.
 *
 * Reversible.
 */
export class CreateScreenDiagnostics1715910000000
  implements MigrationInterface
{
  name = 'CreateScreenDiagnostics1715910000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "screen_diagnostics_kind_enum" AS ENUM (
        'asset_decode', 'network', 'renderer', 'oom', 'unknown'
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "screen_diagnostics" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "screen_id" uuid NOT NULL,
        "kind" "screen_diagnostics_kind_enum" NOT NULL DEFAULT 'unknown',
        "message" text NOT NULL,
        "stack" text,
        "payload_hash" character varying(128),
        "user_agent" character varying(512),
        "recovered" boolean NOT NULL DEFAULT false,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_screen_diagnostics" PRIMARY KEY ("id"),
        CONSTRAINT "FK_screen_diagnostics_screen" FOREIGN KEY ("screen_id")
          REFERENCES "screens"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX "IDX_screen_diagnostics_screen_created_at"
        ON "screen_diagnostics" ("screen_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX "IDX_screen_diagnostics_org_id"
        ON "screen_diagnostics" ("organization_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_screen_diagnostics_org_id"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_screen_diagnostics_screen_created_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "screen_diagnostics"`);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "screen_diagnostics_kind_enum"`,
    );
  }
}
