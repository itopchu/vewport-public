import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AgentImmutableMediaImports1725100000000 implements MigrationInterface {
  name = 'AgentImmutableMediaImports1725100000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE media_contents
      ADD COLUMN is_immutable boolean NOT NULL DEFAULT false,
      ADD COLUMN immutable_sha256 varchar(64),
      ADD CONSTRAINT "CK_media_contents_immutable" CHECK (
        (is_immutable = false AND immutable_sha256 IS NULL) OR
        (is_immutable = true AND immutable_sha256 IS NOT NULL AND immutable_sha256 ~ '^[a-f0-9]{64}$'
          AND mime_type = 'image/png' AND width IS NOT NULL AND width > 0
          AND height IS NOT NULL AND height > 0 AND file_size > 0 AND widget_bundle_keys IS NULL));
      ALTER TABLE agent_operations ADD CONSTRAINT "UQ_agent_operations_id_org" UNIQUE (id, organization_id);
      ALTER TABLE agent_operations DROP CONSTRAINT "CK_agent_operations_result",
        ADD CONSTRAINT "CK_agent_operations_result" CHECK (
          (result IS NULL AND completed_at IS NULL) OR
          (result IS NOT NULL AND completed_at IS NOT NULL AND jsonb_typeof(result) = 'object'
            AND ((action = 'create_design' AND COALESCE(result->>'kind','') = 'design')
              OR (action = 'import_media' AND COALESCE(result->>'kind','') = 'media'))
            AND octet_length(result::text) <= 4096));
      CREATE TABLE agent_media_imports (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL,
        operation_id uuid NOT NULL, phase varchar(16) NOT NULL, reserved_bytes bigint NOT NULL,
        content_id uuid, expires_at timestamptz NOT NULL, retire_after timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_agent_media_import_operation" UNIQUE (operation_id),
        CONSTRAINT "CK_agent_media_import_budget" CHECK (reserved_bytes >= 0 AND expires_at < retire_after),
        CONSTRAINT "CK_agent_media_import_phase" CHECK (
          (phase = 'downloading' AND content_id IS NULL AND reserved_bytes > 0) OR
          (phase = 'prepared' AND content_id IS NOT NULL AND reserved_bytes = 0)),
        CONSTRAINT "FK_agent_media_import_operation" FOREIGN KEY (operation_id, organization_id)
          REFERENCES agent_operations(id, organization_id) ON DELETE RESTRICT,
        CONSTRAINT "FK_agent_media_import_content" FOREIGN KEY (content_id, organization_id)
          REFERENCES media_contents(id, organization_id) ON DELETE RESTRICT
      );
      CREATE INDEX "IDX_agent_media_import_org" ON agent_media_imports(organization_id);
      CREATE INDEX "IDX_agent_media_import_content" ON agent_media_imports(content_id);
      CREATE INDEX "IDX_agent_media_import_retirement" ON agent_media_imports(retire_after);`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM agent_media_imports) OR EXISTS (SELECT 1 FROM media_contents WHERE is_immutable)
        OR EXISTS (SELECT 1 FROM agent_operations WHERE action = 'import_media' AND result IS NOT NULL) THEN
        RAISE EXCEPTION 'Immutable media or recovery ownership remains; use a tested database restore';
      END IF;
    END $$;
    DROP TABLE agent_media_imports;
    ALTER TABLE agent_operations DROP CONSTRAINT "UQ_agent_operations_id_org",
      DROP CONSTRAINT "CK_agent_operations_result",
      ADD CONSTRAINT "CK_agent_operations_result" CHECK (
        (result IS NULL AND completed_at IS NULL) OR
        (result IS NOT NULL AND completed_at IS NOT NULL AND action = 'create_design'
          AND jsonb_typeof(result) = 'object' AND result->>'kind' = 'design' AND octet_length(result::text) <= 4096));
    ALTER TABLE media_contents DROP CONSTRAINT "CK_media_contents_immutable",
      DROP COLUMN immutable_sha256, DROP COLUMN is_immutable;`);
  }
}
