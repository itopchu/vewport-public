import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Source only in recovery batch 03. Apply only with the matching API and a tested backup. */
export class WidgetBundleAccountingAndCleanup1724800000000 implements MigrationInterface {
  name = 'WidgetBundleAccountingAndCleanup1724800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE media_contents
        ADD COLUMN widget_bundle_keys jsonb,
        ADD COLUMN widget_bundle_entry_key text,
        ADD COLUMN widget_bundle_bytes_known boolean NOT NULL DEFAULT true;
      ALTER TABLE widget_plugins
        ADD COLUMN legacy_stored_bytes bigint DEFAULT 0,
        ADD COLUMN revision integer NOT NULL DEFAULT 1;
      UPDATE widget_plugins SET legacy_stored_bytes = NULL
        WHERE bundle_content_id IS NULL AND jsonb_array_length(object_keys) > 0;
      UPDATE media_contents c SET
        widget_bundle_keys = (
          SELECT jsonb_agg(DISTINCT key) FROM (
            SELECT c.storage_key AS key
            UNION ALL SELECT jsonb_array_elements_text(p.object_keys)
              FROM widget_plugins p WHERE p.bundle_content_id = c.id
                AND p.organization_id = c.organization_id
          ) keys
        ), widget_bundle_entry_key = (SELECT MIN(p.entry_key) FROM widget_plugins p
          WHERE p.bundle_content_id = c.id AND p.organization_id = c.organization_id),
        widget_bundle_bytes_known = false
        WHERE EXISTS (SELECT 1 FROM widget_plugins p
          WHERE p.bundle_content_id = c.id AND p.organization_id = c.organization_id);
      ALTER TABLE media_contents ADD CONSTRAINT "UQ_media_contents_id_org" UNIQUE (id, organization_id);
      ALTER TABLE widget_plugins ADD CONSTRAINT "FK_widget_plugins_bundle_content"
        FOREIGN KEY (bundle_content_id, organization_id) REFERENCES media_contents(id, organization_id) ON DELETE RESTRICT;
      CREATE INDEX "IDX_widget_plugins_bundle_content" ON widget_plugins(bundle_content_id);
      CREATE TABLE widget_bundle_installs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL,
        slug varchar(140) NOT NULL,
        version varchar(40) NOT NULL,
        content_id uuid NOT NULL,
        plugin_id uuid,
        expected_revision integer,
        cancelled boolean NOT NULL DEFAULT false,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "FK_widget_bundle_installs_content" FOREIGN KEY (content_id, organization_id)
          REFERENCES media_contents(id, organization_id) ON DELETE RESTRICT
      );
      CREATE INDEX "IDX_widget_bundle_installs_org" ON widget_bundle_installs(organization_id);
      CREATE INDEX "IDX_widget_bundle_installs_content" ON widget_bundle_installs(content_id);
      CREATE INDEX "IDX_widget_bundle_installs_target" ON widget_bundle_installs(organization_id, slug, version);
      CREATE INDEX "IDX_widget_bundle_installs_expiry" ON widget_bundle_installs(expires_at);
      CREATE TABLE media_cleanup_jobs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL,
        source_kind varchar(24) NOT NULL,
        source_id uuid NOT NULL,
        object_keys jsonb NOT NULL,
        charged_bytes bigint,
        inventory_bytes bigint NOT NULL DEFAULT 0,
        expected_revision integer,
        attempts integer NOT NULL DEFAULT 0,
        next_attempt_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_media_cleanup_jobs_source" UNIQUE (source_kind, source_id),
        CONSTRAINT "CK_media_cleanup_jobs_bytes" CHECK (charged_bytes IS NULL OR charged_bytes >= 0)
      );
      CREATE INDEX "IDX_media_cleanup_jobs_org" ON media_cleanup_jobs(organization_id);
      CREATE INDEX "IDX_media_cleanup_jobs_due" ON media_cleanup_jobs(next_attempt_at);
      INSERT INTO media_cleanup_jobs (organization_id, source_kind, source_id, object_keys, charged_bytes, expected_revision)
        SELECT p.organization_id, 'widget-inventory', p.id,
          (SELECT COALESCE(jsonb_agg(DISTINCT key), '[]'::jsonb) FROM jsonb_array_elements_text(p.object_keys) key),
          0, p.revision
        FROM widget_plugins p WHERE p.bundle_content_id IS NULL AND p.legacy_stored_bytes IS NULL;
      INSERT INTO media_cleanup_jobs (organization_id, source_kind, source_id, object_keys, charged_bytes)
        SELECT organization_id, 'bundle-inventory', id, widget_bundle_keys, 0
        FROM media_contents WHERE widget_bundle_keys IS NOT NULL AND widget_bundle_bytes_known = false;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Never erase the only recovery record or silently make new bundle bytes unmetered.
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM media_cleanup_jobs)
          OR EXISTS (SELECT 1 FROM widget_bundle_installs)
          OR EXISTS (SELECT 1 FROM media_contents WHERE widget_bundle_keys IS NOT NULL)
        THEN RAISE EXCEPTION 'Bundle storage work exists; use the tested database+media restore procedure';
        END IF;
      END $$;
      DROP TABLE media_cleanup_jobs;
      DROP TABLE widget_bundle_installs;
      DROP INDEX "IDX_widget_plugins_bundle_content";
      ALTER TABLE widget_plugins DROP CONSTRAINT "FK_widget_plugins_bundle_content",
        DROP COLUMN legacy_stored_bytes, DROP COLUMN revision;
      ALTER TABLE media_contents DROP COLUMN widget_bundle_keys,
        DROP COLUMN widget_bundle_entry_key,
        DROP COLUMN widget_bundle_bytes_known;
      ALTER TABLE media_contents DROP CONSTRAINT "UQ_media_contents_id_org";
    `);
  }
}
