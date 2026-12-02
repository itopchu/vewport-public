import { TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';

export class AgentPublicationDecisions1726800000000 implements MigrationInterface {
  name = 'AgentPublicationDecisions1726800000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Publication decision installation requires an active transaction');
    await runner.query(`ALTER TABLE public.agent_publication_plans ADD CONSTRAINT "UQ_agent_publication_plans_id_org" UNIQUE(id,organization_id);
      CREATE TABLE public.agent_publication_decisions (
        id uuid NOT NULL DEFAULT uuid_generate_v4(), organization_id uuid NOT NULL, plan_id uuid NOT NULL,
        client_nonce uuid NOT NULL, expected_decision_id uuid, sequence integer NOT NULL, decision varchar(8) NOT NULL,
        reviewer_user_id uuid NOT NULL, context_sha256 varchar(64) NOT NULL, draft_sha256 varchar(64) NOT NULL,
        record jsonb NOT NULL, created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
        CONSTRAINT "PK_agent_publication_decisions" PRIMARY KEY(id),
        CONSTRAINT "FK_agent_publication_decisions_plan" FOREIGN KEY(plan_id,organization_id) REFERENCES public.agent_publication_plans(id,organization_id) ON DELETE CASCADE,
        CONSTRAINT "UQ_agent_publication_decisions_nonce" UNIQUE(organization_id,plan_id,client_nonce),
        CONSTRAINT "UQ_agent_publication_decisions_sequence" UNIQUE(organization_id,plan_id,sequence)
      )`);
    await runner.addColumn('public.agent_publication_decisions', new TableColumn({ name: 'stored_bytes', type: 'integer', isNullable: false,
      asExpression: 'octet_length(record::text)', generatedType: 'STORED' }));
    await runner.query(`ALTER TABLE public.agent_publication_decisions ADD CONSTRAINT "CK_agent_publication_decisions_bounds"
      CHECK(sequence BETWEEN 1 AND 256 AND decision IN ('approved','rejected') AND NOT (sequence = 256 AND decision = 'approved') AND stored_bytes > 0 AND stored_bytes <= 4096);
      CREATE INDEX "IDX_agent_publication_decisions_plan" ON public.agent_publication_decisions(organization_id,plan_id);
      CREATE INDEX "IDX_agent_publication_decisions_reviewer" ON public.agent_publication_decisions(reviewer_user_id);
      CREATE FUNCTION public.vewport_guard_publication_decision_v1() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE plan_row public.agent_publication_plans%ROWTYPE; previous public.agent_publication_decisions%ROWTYPE;
      BEGIN
        IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'Publication decisions are immutable' USING ERRCODE='23514'; END IF;
        SELECT * INTO plan_row FROM public.agent_publication_plans WHERE id=NEW.plan_id AND organization_id=NEW.organization_id FOR UPDATE;
        IF NOT FOUND OR plan_row.expires_at <= statement_timestamp() OR NEW.context_sha256 <> plan_row.context_sha256 OR NEW.draft_sha256 <> plan_row.draft_sha256
          OR NEW.expires_at > plan_row.expires_at OR (NEW.decision='rejected' AND NEW.expires_at <> plan_row.expires_at)
          OR NEW.created_at < plan_row.created_at OR NEW.created_at >= NEW.expires_at
          THEN RAISE EXCEPTION 'Publication decision context is unavailable' USING ERRCODE='23514'; END IF;
        SELECT * INTO previous FROM public.agent_publication_decisions WHERE plan_id=NEW.plan_id AND organization_id=NEW.organization_id ORDER BY sequence DESC LIMIT 1;
        IF NEW.sequence <> COALESCE(previous.sequence,0)+1 OR NEW.expected_decision_id IS DISTINCT FROM previous.id OR (NEW.sequence=256 AND NEW.decision='approved')
          OR NEW.record->>'id' IS DISTINCT FROM NEW.id::text OR NEW.record->>'planId' IS DISTINCT FROM NEW.plan_id::text
          OR NEW.record->>'decision' IS DISTINCT FROM NEW.decision OR NEW.record->>'reviewerUserId' IS DISTINCT FROM NEW.reviewer_user_id::text
          OR NEW.record->>'sequence' IS DISTINCT FROM NEW.sequence::text
          THEN RAISE EXCEPTION 'Publication decision sequence or receipt is unavailable' USING ERRCODE='23514'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER vewport_guard_publication_decision BEFORE INSERT OR UPDATE ON public.agent_publication_decisions
        FOR EACH ROW EXECUTE FUNCTION public.vewport_guard_publication_decision_v1()`);
  }
  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Publication decision rollback requires an active transaction');
    await runner.query('LOCK TABLE public.agent_publication_plans IN ACCESS EXCLUSIVE MODE');
    const rows: unknown = await runner.query('SELECT EXISTS(SELECT 1 FROM public.agent_publication_plans) AS occupied');
    const row: unknown = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (!row || typeof row !== 'object' || !('occupied' in row) || row.occupied !== false) throw new Error('Retained publication plans prevent decision rollback');
    await runner.dropColumn('public.agent_publication_decisions', 'stored_bytes');
    await runner.query('DROP TABLE public.agent_publication_decisions; DROP FUNCTION public.vewport_guard_publication_decision_v1(); ALTER TABLE public.agent_publication_plans DROP CONSTRAINT "UQ_agent_publication_plans_id_org"');
  }
}
