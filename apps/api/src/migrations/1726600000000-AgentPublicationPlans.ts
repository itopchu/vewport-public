import { TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';

export class AgentPublicationPlans1726600000000 implements MigrationInterface {
  name = 'AgentPublicationPlans1726600000000';

  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Publication plan installation requires an active transaction');
    await runner.query(`CREATE TABLE public.agent_publication_plans (
      id uuid NOT NULL, organization_id uuid NOT NULL, created_by_user_id uuid NOT NULL, api_key_id uuid NOT NULL,
      draft_operation_id uuid NOT NULL, screen_id uuid NOT NULL, draft_sha256 varchar(64) NOT NULL,
      context_sha256 varchar(64) NOT NULL, context jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
      CONSTRAINT "PK_agent_publication_plans" PRIMARY KEY (id),
      CONSTRAINT "FK_agent_publication_plans_operation" FOREIGN KEY (id, organization_id) REFERENCES public.agent_operations(id, organization_id) ON DELETE CASCADE,
      CONSTRAINT "FK_agent_publication_plans_draft" FOREIGN KEY (organization_id, draft_operation_id) REFERENCES public.agent_design_drafts(organization_id, operation_id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
      CONSTRAINT "CK_agent_publication_plans_hashes" CHECK (draft_sha256 ~ '^[a-f0-9]{64}$' AND context_sha256 ~ '^[a-f0-9]{64}$'),
      CONSTRAINT "CK_agent_publication_plans_age" CHECK (created_at < expires_at)
    )`);
    await runner.addColumn('public.agent_publication_plans', new TableColumn({ name: 'stored_bytes', type: 'integer', isNullable: false,
      asExpression: 'octet_length(context::text)', generatedType: 'STORED' }));
    await runner.query(`ALTER TABLE public.agent_publication_plans ADD CONSTRAINT "CK_agent_publication_plans_context"
      CHECK (jsonb_typeof(context) = 'object' AND stored_bytes > 0 AND stored_bytes <= 1048576);
      CREATE INDEX "IDX_agent_publication_plans_org" ON public.agent_publication_plans(organization_id);
      CREATE INDEX "IDX_agent_publication_plans_expiry" ON public.agent_publication_plans(expires_at);
      CREATE INDEX "IDX_agent_publication_plans_draft" ON public.agent_publication_plans(organization_id,draft_operation_id);
      CREATE FUNCTION public.vewport_guard_publication_plan_v1() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE operation_row public.agent_operations%ROWTYPE; draft_row public.agent_design_drafts%ROWTYPE;
        publish_expires timestamptz; publish_created timestamptz;
      BEGIN
        IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'Prepared publication plans are immutable' USING ERRCODE = '23514'; END IF;
        SELECT * INTO operation_row FROM public.agent_operations WHERE id = NEW.id AND organization_id = NEW.organization_id FOR SHARE;
        IF NOT FOUND OR operation_row.action <> 'publish' OR operation_row.result IS NOT NULL OR operation_row.cancelled_at IS NOT NULL
          OR operation_row.created_by_user_id <> NEW.created_by_user_id OR operation_row.api_key_id <> NEW.api_key_id
          OR operation_row.expires_at <= statement_timestamp() THEN RAISE EXCEPTION 'Publication identity is unavailable' USING ERRCODE = '23514'; END IF;
        publish_expires := operation_row.expires_at; publish_created := operation_row.created_at;
        SELECT * INTO operation_row FROM public.agent_operations WHERE id = NEW.draft_operation_id AND organization_id = NEW.organization_id FOR SHARE;
        IF NOT FOUND OR operation_row.action <> 'create_design' OR operation_row.result->>'kind' IS DISTINCT FROM 'design'
          OR operation_row.created_by_user_id <> NEW.created_by_user_id OR operation_row.api_key_id <> NEW.api_key_id
          THEN RAISE EXCEPTION 'Publication draft owner is unavailable' USING ERRCODE = '23514'; END IF;
        SELECT * INTO draft_row FROM public.agent_design_drafts WHERE organization_id = NEW.organization_id AND operation_id = NEW.draft_operation_id FOR SHARE;
        IF NOT FOUND OR draft_row.sha256 <> NEW.draft_sha256 OR NEW.expires_at <> LEAST(publish_expires,draft_row.expires_at)
          OR NEW.created_at < publish_created OR NEW.created_at >= NEW.expires_at
          OR NEW.context->'target'->>'id' IS DISTINCT FROM NEW.screen_id::text
          THEN RAISE EXCEPTION 'Publication draft/context is unavailable' USING ERRCODE = '23514'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER vewport_guard_publication_plan BEFORE INSERT OR UPDATE ON public.agent_publication_plans
        FOR EACH ROW EXECUTE FUNCTION public.vewport_guard_publication_plan_v1();`);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Publication plan rollback requires an active transaction');
    await runner.query('LOCK TABLE public.agent_publication_plans IN ACCESS EXCLUSIVE MODE');
    const rows: unknown = await runner.query('SELECT EXISTS(SELECT 1 FROM public.agent_publication_plans) AS occupied');
    const row: unknown = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (!row || typeof row !== 'object' || !('occupied' in row) || row.occupied !== false)
      throw new Error('Retained publication plans prevent rollback');
    await runner.dropColumn('public.agent_publication_plans', 'stored_bytes');
    await runner.query('DROP TABLE public.agent_publication_plans; DROP FUNCTION public.vewport_guard_publication_plan_v1()');
  }
}
