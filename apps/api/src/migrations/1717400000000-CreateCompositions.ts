import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The `compositions` table — the "page" layer of the content hierarchy
 * (Media → Design → **Composition** → Playlist → Screen → VideoWall).
 *
 * A composition is a reusable canvas (`canvas_w` × `canvas_h`) holding a
 * bounded JSONB `placements` array. Each placement references its source
 * content (design / media / widget / livestream) by id, never an
 * embedded copy, so an edit to a referenced Design/Media propagates to
 * every composition that places it (live binding lands in a later
 * phase). The array is JSONB rather than a child table because it is
 * always read and written together with the row, mirroring
 * `designs.canvas_data` and `layouts.zones`.
 *
 * Per-client ownership (Phase 4b): `created_by_id` is NOT NULL — a
 * composition is private to its creator inside the org; SUPER_ADMIN
 * bypasses the filter at the service layer. The user FKs are `SET NULL`
 * on delete so a composition outlives the user who authored it
 * (matching designs / layouts). The composition cascade-deletes with
 * its owning organization.
 *
 * Additive and fully reversible — Phase 1 of the composition redesign.
 */
export class CreateCompositions1717400000000 implements MigrationInterface {
  name = 'CreateCompositions1717400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "public"."composition_status_enum" AS ENUM (
        'draft', 'published', 'archived'
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "compositions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "name" character varying(255) NOT NULL,
        "description" text,
        "canvas_w" integer NOT NULL,
        "canvas_h" integer NOT NULL,
        "background_color" character varying(32),
        "placements" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "thumbnail_url" text,
        "status" "public"."composition_status_enum" NOT NULL DEFAULT 'draft',
        "current_version" integer NOT NULL DEFAULT 1,
        "is_auto" boolean NOT NULL DEFAULT false,
        "created_by_id" uuid NOT NULL,
        "last_edited_by_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_compositions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_compositions_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_compositions_created_by"
          FOREIGN KEY ("created_by_id") REFERENCES "users" ("id") ON DELETE SET NULL,
        CONSTRAINT "FK_compositions_last_edited_by"
          FOREIGN KEY ("last_edited_by_id") REFERENCES "users" ("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_compositions_org_created_at"
         ON "compositions" ("organization_id", "created_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_compositions_org_updated_at"
         ON "compositions" ("organization_id", "updated_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_compositions_org_status"
         ON "compositions" ("organization_id", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_compositions_org_creator_created_at"
         ON "compositions" ("organization_id", "created_by_id", "created_at" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_compositions_org_creator_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_compositions_org_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_compositions_org_updated_at"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_compositions_org_created_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "compositions"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."composition_status_enum"`);
  }
}
