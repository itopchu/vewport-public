import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase 5 — mechanical rename of the `Layout` domain to `VideoWall`.
 *
 * Renames, in metadata only (no data rewrite — every statement is an
 * instant catalog update, safe on a populated prod table):
 *
 *   table   `layouts`                       -> `video_walls`
 *   index   `IDX_layouts_org_created_at`     -> `IDX_video_walls_org_created_at`
 *   pk/fks  `PK_layouts`, `FK_layouts_*`     -> `PK_video_walls`, `FK_video_walls_*`
 *   column  `screens.owner_layout_id`        -> `screens.owner_video_wall_id`
 *   fk      `FK_screens_owner_layout`        -> `FK_screens_owner_video_wall`
 *   index   `IDX_screens_owner_layout_id`    -> `IDX_screens_owner_video_wall_id`
 *
 * Postgres automatically keeps the `screens` → video-wall foreign key
 * pointing at the renamed table, so only the constraint *labels* change.
 * Behaviour is preserved exactly. Every statement is guarded so a partial
 * re-run (or a fresh DB where some objects never existed) is a no-op
 * rather than an error. `down()` reverses every rename.
 */
export class RenameLayoutsToVideoWalls1717800000000
  implements MigrationInterface
{
  name = 'RenameLayoutsToVideoWalls1717800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // table layouts -> video_walls
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='layouts')
           AND NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='video_walls')
        THEN ALTER TABLE "layouts" RENAME TO "video_walls"; END IF;
      END $$;`);

    // video_walls own index + constraints
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_class WHERE relkind='i' AND relname='IDX_layouts_org_created_at')
        THEN ALTER INDEX "IDX_layouts_org_created_at" RENAME TO "IDX_video_walls_org_created_at"; END IF;
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='PK_layouts')
        THEN ALTER TABLE "video_walls" RENAME CONSTRAINT "PK_layouts" TO "PK_video_walls"; END IF;
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='FK_layouts_organization')
        THEN ALTER TABLE "video_walls" RENAME CONSTRAINT "FK_layouts_organization" TO "FK_video_walls_organization"; END IF;
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='FK_layouts_created_by')
        THEN ALTER TABLE "video_walls" RENAME CONSTRAINT "FK_layouts_created_by" TO "FK_video_walls_created_by"; END IF;
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='FK_layouts_last_edited_by')
        THEN ALTER TABLE "video_walls" RENAME CONSTRAINT "FK_layouts_last_edited_by" TO "FK_video_walls_last_edited_by"; END IF;
      END $$;`);

    // screens.owner_layout_id -> owner_video_wall_id (+ fk + index labels)
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='screens' AND column_name='owner_layout_id')
           AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='screens' AND column_name='owner_video_wall_id')
        THEN ALTER TABLE "screens" RENAME COLUMN "owner_layout_id" TO "owner_video_wall_id"; END IF;
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='FK_screens_owner_layout')
        THEN ALTER TABLE "screens" RENAME CONSTRAINT "FK_screens_owner_layout" TO "FK_screens_owner_video_wall"; END IF;
        IF EXISTS (SELECT 1 FROM pg_class WHERE relkind='i' AND relname='IDX_screens_owner_layout_id')
        THEN ALTER INDEX "IDX_screens_owner_layout_id" RENAME TO "IDX_screens_owner_video_wall_id"; END IF;
      END $$;`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // reverse screens column + labels
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_class WHERE relkind='i' AND relname='IDX_screens_owner_video_wall_id')
        THEN ALTER INDEX "IDX_screens_owner_video_wall_id" RENAME TO "IDX_screens_owner_layout_id"; END IF;
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='FK_screens_owner_video_wall')
        THEN ALTER TABLE "screens" RENAME CONSTRAINT "FK_screens_owner_video_wall" TO "FK_screens_owner_layout"; END IF;
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='screens' AND column_name='owner_video_wall_id')
           AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='screens' AND column_name='owner_layout_id')
        THEN ALTER TABLE "screens" RENAME COLUMN "owner_video_wall_id" TO "owner_layout_id"; END IF;
      END $$;`);

    // reverse video_walls index + constraints
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='FK_video_walls_last_edited_by')
        THEN ALTER TABLE "video_walls" RENAME CONSTRAINT "FK_video_walls_last_edited_by" TO "FK_layouts_last_edited_by"; END IF;
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='FK_video_walls_created_by')
        THEN ALTER TABLE "video_walls" RENAME CONSTRAINT "FK_video_walls_created_by" TO "FK_layouts_created_by"; END IF;
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='FK_video_walls_organization')
        THEN ALTER TABLE "video_walls" RENAME CONSTRAINT "FK_video_walls_organization" TO "FK_layouts_organization"; END IF;
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='PK_video_walls')
        THEN ALTER TABLE "video_walls" RENAME CONSTRAINT "PK_video_walls" TO "PK_layouts"; END IF;
        IF EXISTS (SELECT 1 FROM pg_class WHERE relkind='i' AND relname='IDX_video_walls_org_created_at')
        THEN ALTER INDEX "IDX_video_walls_org_created_at" RENAME TO "IDX_layouts_org_created_at"; END IF;
      END $$;`);

    // reverse table rename last (so the constraint/index renames above resolve)
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='video_walls')
           AND NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public' AND tablename='layouts')
        THEN ALTER TABLE "video_walls" RENAME TO "layouts"; END IF;
      END $$;`);
  }
}
