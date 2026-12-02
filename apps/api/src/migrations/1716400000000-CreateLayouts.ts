import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The `layouts` table — the spatial-canvas resource.
 *
 * A layout is the "where things go" surface of a signage installation:
 * a logical pixel space (`canvas_w` × `canvas_h`) holding three JSONB
 * collections — `zones` (playlist-backed content regions), `elements`
 * (direct media / text / widget items), and `screen_bindings` (the
 * mapping from a sub-rectangle of the layout to a physical screen, so
 * one layout can drive a multi-screen video wall).
 *
 * The three collections are JSONB rather than child tables because they
 * are always read and written together as a unit with the layout row,
 * mirroring how `designs.canvas_data` is a JSONB column.
 *
 * The layout cascade-deletes with its owning organization. The
 * `created_by_id` / `last_edited_by_id` user FKs are `SET NULL` on
 * delete so a layout outlives the user who authored it. A composite
 * index on `(organization_id, created_at)` backs the org-scoped,
 * created-at-ordered keyset list query.
 *
 * Reversible.
 */
export class CreateLayouts1716400000000 implements MigrationInterface {
  name = 'CreateLayouts1716400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "layouts" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "name" character varying(255) NOT NULL,
        "canvas_w" integer NOT NULL,
        "canvas_h" integer NOT NULL,
        "zones" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "elements" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "screen_bindings" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "created_by_id" uuid,
        "last_edited_by_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_layouts" PRIMARY KEY ("id"),
        CONSTRAINT "FK_layouts_organization"
          FOREIGN KEY ("organization_id") REFERENCES "organizations" ("id") ON DELETE CASCADE,
        CONSTRAINT "FK_layouts_created_by"
          FOREIGN KEY ("created_by_id") REFERENCES "users" ("id") ON DELETE SET NULL,
        CONSTRAINT "FK_layouts_last_edited_by"
          FOREIGN KEY ("last_edited_by_id") REFERENCES "users" ("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "IDX_layouts_org_created_at" ON "layouts" ("organization_id", "created_at" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_layouts_org_created_at"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "layouts"`);
  }
}
