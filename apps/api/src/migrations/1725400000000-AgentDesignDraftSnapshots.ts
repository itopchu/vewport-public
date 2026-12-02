import { TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';

export class AgentDesignDraftSnapshots1725400000000 implements MigrationInterface {
  name = 'AgentDesignDraftSnapshots1725400000000';

  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Immutable design draft installation requires an active transaction');
    await runner.query(`CREATE TABLE public.agent_design_drafts (
      organization_id uuid NOT NULL,
      operation_id uuid NOT NULL,
      design_id uuid NOT NULL,
      snapshot jsonb NOT NULL,
      sha256 varchar(64) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      CONSTRAINT "PK_agent_design_drafts" PRIMARY KEY (organization_id, operation_id),
      CONSTRAINT "FK_agent_design_drafts_operation" FOREIGN KEY (operation_id, organization_id) REFERENCES public.agent_operations(id, organization_id) ON DELETE CASCADE,
      CONSTRAINT "CK_agent_design_drafts_hash" CHECK (sha256 ~ '^[a-f0-9]{64}$'),
      CONSTRAINT "CK_agent_design_drafts_age" CHECK (created_at < expires_at)
    )`);
    // Native column DDL also records the expression in TypeORM's metadata table,
    // so future migration generation can introspect it without schema drift.
    await runner.addColumn('public.agent_design_drafts', new TableColumn({
      name: 'stored_bytes', type: 'integer', isNullable: false,
      asExpression: 'octet_length(snapshot::text)', generatedType: 'STORED',
    }));
    await runner.query(`ALTER TABLE public.agent_design_drafts ADD CONSTRAINT "CK_agent_design_drafts_body"
      CHECK (jsonb_typeof(snapshot) = 'object' AND COALESCE(snapshot->>'format','') = '1' AND COALESCE(snapshot->>'sourceDesignId','') = design_id::text AND COALESCE(jsonb_typeof(snapshot->'spec'),'') = 'object' AND COALESCE(jsonb_typeof(snapshot->'canvas'),'') = 'object' AND COALESCE(jsonb_typeof(snapshot->'animation'),'') IN ('object','null') AND stored_bytes > 0 AND stored_bytes <= 1048576);
    CREATE INDEX "IDX_agent_design_drafts_expiry" ON public.agent_design_drafts(expires_at);
    CREATE FUNCTION public.vewport_guard_agent_design_draft_v1()
    RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
    DECLARE original public.agent_operations%ROWTYPE;
    BEGIN
      IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'Design draft snapshots are immutable'; END IF;
      SELECT * INTO original FROM public.agent_operations
      WHERE id = NEW.operation_id AND organization_id = NEW.organization_id;
      IF NOT FOUND OR original.action <> 'create_design' OR original.cancelled_at IS NOT NULL
        OR original.completed_at IS NOT NULL OR NEW.expires_at <> original.expires_at
        OR NEW.created_at < original.created_at OR NEW.created_at >= original.expires_at THEN
        RAISE EXCEPTION 'Design draft does not match an unfinished creation identity';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER vewport_guard_agent_design_draft BEFORE INSERT OR UPDATE ON public.agent_design_drafts
    FOR EACH ROW EXECUTE FUNCTION public.vewport_guard_agent_design_draft_v1()`);
    // No backfill from mutable library designs: an old creation receipt cannot
    // establish the exact original payload. A later plan must refuse absent drafts.
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Immutable design draft removal requires an active transaction');
    await runner.query('LOCK TABLE public.agent_operations, public.agent_design_drafts IN ACCESS EXCLUSIVE MODE');
    await runner.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM public.agent_design_drafts) THEN
        RAISE EXCEPTION 'Immutable design draft content remains; expire it safely or use a tested database restore';
      END IF;
    END $$;
    DROP TRIGGER vewport_guard_agent_design_draft ON public.agent_design_drafts;
    DROP FUNCTION public.vewport_guard_agent_design_draft_v1()`);
    await runner.dropTable('public.agent_design_drafts');
  }
}
