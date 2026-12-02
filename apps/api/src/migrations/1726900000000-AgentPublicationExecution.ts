import { TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';

const previousResultCheck = "(result IS NULL AND completed_at IS NULL) OR (result IS NOT NULL AND completed_at IS NOT NULL AND jsonb_typeof(result) = 'object' AND ((action = 'create_design' AND COALESCE(result->>'kind','') = 'design') OR (action = 'import_media' AND COALESCE(result->>'kind','') = 'media')) AND octet_length(result::text) <= 4096)";
const publicationResultCheck = "(result IS NULL AND completed_at IS NULL) OR (result IS NOT NULL AND completed_at IS NOT NULL AND jsonb_typeof(result) = 'object' AND ((action = 'create_design' AND COALESCE(result->>'kind','') = 'design') OR (action = 'import_media' AND COALESCE(result->>'kind','') = 'media') OR (action = 'publish' AND COALESCE(result->>'kind','') = 'publication')) AND octet_length(result::text) <= 4096)";

/** Execution metadata is independent of the expiring human-review tables. */
export class AgentPublicationExecution1726900000000 implements MigrationInterface {
  name = 'AgentPublicationExecution1726900000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Publication execution installation requires a transaction');
    await runner.query(`LOCK TABLE public.agent_operations, public.agent_publication_plans IN SHARE ROW EXCLUSIVE MODE;
      ALTER TABLE public.agent_operations DROP CONSTRAINT "CK_agent_operations_result";
      ALTER TABLE public.agent_operations ADD CONSTRAINT "CK_agent_operations_result" CHECK (${publicationResultCheck});
      CREATE TABLE public.agent_publication_commits (
        operation_id uuid NOT NULL, organization_id uuid NOT NULL, record jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_publication_commits" PRIMARY KEY(operation_id),
        CONSTRAINT "FK_agent_publication_commits_org" FOREIGN KEY(organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
        CONSTRAINT "FK_agent_publication_commits_operation" FOREIGN KEY(operation_id,organization_id) REFERENCES public.agent_operations(id,organization_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
      )`);
    await runner.addColumn('public.agent_publication_commits', new TableColumn({ name: 'stored_bytes', type: 'integer', isNullable: false,
      asExpression: 'octet_length(record::text)', generatedType: 'STORED' }));
    await runner.query(`ALTER TABLE public.agent_publication_commits ADD CONSTRAINT "CK_agent_publication_commits_bytes" CHECK(stored_bytes > 0 AND stored_bytes <= 1048576);
      CREATE INDEX "IDX_agent_publication_commits_org" ON public.agent_publication_commits(organization_id);
      CREATE TABLE public.agent_publication_deliveries (
        operation_id uuid NOT NULL, organization_id uuid NOT NULL, screen_id uuid NOT NULL,
        state varchar(16) NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0,
        next_attempt_at timestamptz NOT NULL DEFAULT now(), attempt_token uuid, last_reason varchar(32), notified_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_publication_deliveries" PRIMARY KEY(operation_id),
        CONSTRAINT "FK_agent_publication_deliveries_org" FOREIGN KEY(organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
        CONSTRAINT "FK_agent_publication_deliveries_operation" FOREIGN KEY(operation_id,organization_id) REFERENCES public.agent_operations(id,organization_id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
        CONSTRAINT "CK_agent_publication_deliveries_state" CHECK(state IN ('pending','notified','blocked')),
        CONSTRAINT "CK_agent_publication_deliveries_attempts" CHECK(attempts BETWEEN 0 AND 100),
        CONSTRAINT "CK_agent_publication_deliveries_token" CHECK(state = 'pending' OR attempt_token IS NULL),
        CONSTRAINT "CK_agent_publication_deliveries_notified" CHECK((state = 'notified') = (notified_at IS NOT NULL)),
        CONSTRAINT "CK_agent_publication_deliveries_reason" CHECK(last_reason IS NULL OR last_reason IN ('workspace-unavailable','target-unavailable','relay-unavailable','attempt-limit'))
      );
      CREATE INDEX "IDX_agent_publication_deliveries_due" ON public.agent_publication_deliveries(state,next_attempt_at);
      CREATE INDEX "IDX_agent_publication_deliveries_org" ON public.agent_publication_deliveries(organization_id);
      CREATE FUNCTION public.vewport_guard_publication_commit_v1() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE operation_row public.agent_operations%ROWTYPE; plan_row public.agent_publication_plans%ROWTYPE; decision_row public.agent_publication_decisions%ROWTYPE;
      BEGIN
        IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'Publication commits are immutable' USING ERRCODE='23514'; END IF;
        SELECT * INTO operation_row FROM public.agent_operations WHERE id=NEW.operation_id AND organization_id=NEW.organization_id FOR UPDATE;
        IF NOT FOUND OR operation_row.action <> 'publish' OR operation_row.completed_at IS NULL OR operation_row.cancelled_at IS NOT NULL
          OR operation_row.result->>'kind' IS DISTINCT FROM 'publication' THEN RAISE EXCEPTION 'Publication operation is unavailable' USING ERRCODE='23514'; END IF;
        SELECT * INTO plan_row FROM public.agent_publication_plans WHERE id=NEW.operation_id AND organization_id=NEW.organization_id FOR SHARE;
        IF NOT FOUND OR plan_row.expires_at <= clock_timestamp() THEN RAISE EXCEPTION 'Publication plan is unavailable' USING ERRCODE='23514'; END IF;
        SELECT * INTO decision_row FROM public.agent_publication_decisions WHERE plan_id=NEW.operation_id AND organization_id=NEW.organization_id ORDER BY sequence DESC LIMIT 1 FOR SHARE;
        IF NOT FOUND OR decision_row.decision <> 'approved' OR decision_row.expires_at <= clock_timestamp()
          OR NEW.record->>'format' IS DISTINCT FROM '1' OR NEW.record->>'planId' IS DISTINCT FROM NEW.operation_id::text
          OR NEW.record->>'approvedDecisionId' IS DISTINCT FROM decision_row.id::text OR NEW.record->>'reviewerUserId' IS DISTINCT FROM decision_row.reviewer_user_id::text
          OR NEW.record->>'contextSha256' IS DISTINCT FROM plan_row.context_sha256 OR NEW.record->>'draftSha256' IS DISTINCT FROM plan_row.draft_sha256
          OR NEW.record->'priorAssignment' IS DISTINCT FROM plan_row.context->'priorAssignment'
          OR NEW.record->>'screenId' IS DISTINCT FROM plan_row.screen_id::text OR jsonb_typeof(NEW.record->'afterRevisions') IS DISTINCT FROM 'array'
          OR jsonb_array_length(NEW.record->'afterRevisions') NOT BETWEEN 1 AND 512
          OR operation_row.result->'publication'->>'state' IS DISTINCT FROM 'committed'
          OR operation_row.result->'publication'->>'planId' IS DISTINCT FROM NEW.operation_id::text
          OR operation_row.result->'publication'->>'deliveryIntentId' IS DISTINCT FROM NEW.operation_id::text
          OR operation_row.result->'publication'->>'approvedDecisionId' IS DISTINCT FROM decision_row.id::text
          OR operation_row.result->'publication'->>'screenId' IS DISTINCT FROM NEW.record->>'screenId'
          OR operation_row.result->'publication'->>'playlistId' IS DISTINCT FROM NEW.record->>'playlistId'
          OR operation_row.result->'publication'->>'compositionId' IS DISTINCT FROM NEW.record->>'compositionId'
          OR operation_row.result->'publication'->>'designId' IS DISTINCT FROM NEW.record->>'designId'
          OR operation_row.result->'publication'->>'committedAt' IS DISTINCT FROM NEW.record->>'committedAt'
          THEN RAISE EXCEPTION 'Publication commit differs from its approval or receipt' USING ERRCODE='23514'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER vewport_guard_publication_commit BEFORE INSERT OR UPDATE ON public.agent_publication_commits
        FOR EACH ROW EXECUTE FUNCTION public.vewport_guard_publication_commit_v1();
      CREATE CONSTRAINT TRIGGER vewport_fence_publication_commit_at_commit AFTER INSERT ON public.agent_publication_commits
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.vewport_guard_publication_commit_v1();
      CREATE FUNCTION public.vewport_guard_publication_delivery_v1() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE committed public.agent_publication_commits%ROWTYPE;
      BEGIN
        IF TG_OP='INSERT' THEN
          SELECT * INTO committed FROM public.agent_publication_commits WHERE operation_id=NEW.operation_id AND organization_id=NEW.organization_id;
          IF NOT FOUND OR committed.record->>'screenId' IS DISTINCT FROM NEW.screen_id::text OR NEW.state <> 'pending'
            OR NEW.attempts <> 0 OR NEW.attempt_token IS NOT NULL OR NEW.notified_at IS NOT NULL OR NEW.last_reason IS NOT NULL
            THEN RAISE EXCEPTION 'Publication delivery has no matching committed intent' USING ERRCODE='23514'; END IF;
        ELSE
          IF ROW(OLD.operation_id,OLD.organization_id,OLD.screen_id,OLD.created_at) IS DISTINCT FROM ROW(NEW.operation_id,NEW.organization_id,NEW.screen_id,NEW.created_at)
            OR NEW.attempts < OLD.attempts OR (OLD.state='notified' AND ROW(NEW.state,NEW.attempts,NEW.notified_at) IS DISTINCT FROM ROW(OLD.state,OLD.attempts,OLD.notified_at))
            THEN RAISE EXCEPTION 'Publication delivery identity is immutable' USING ERRCODE='23514'; END IF;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER vewport_guard_publication_delivery BEFORE INSERT OR UPDATE ON public.agent_publication_deliveries
        FOR EACH ROW EXECUTE FUNCTION public.vewport_guard_publication_delivery_v1()`);
  }
  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Publication execution rollback requires a transaction');
    await runner.query('LOCK TABLE public.agent_operations, public.agent_publication_plans, public.agent_publication_commits, public.agent_publication_deliveries IN ACCESS EXCLUSIVE MODE');
    const rows: unknown = await runner.query("SELECT EXISTS(SELECT 1 FROM public.agent_publication_plans) OR EXISTS(SELECT 1 FROM public.agent_publication_commits) OR EXISTS(SELECT 1 FROM public.agent_publication_deliveries) OR EXISTS(SELECT 1 FROM public.agent_operations WHERE result->>'kind'='publication') AS occupied");
    const row: unknown = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (!row || typeof row !== 'object' || !('occupied' in row) || row.occupied !== false) throw new Error('Retained publication records prevent execution rollback');
    await runner.dropColumn('public.agent_publication_commits', 'stored_bytes');
    await runner.query(`DROP TABLE public.agent_publication_deliveries; DROP FUNCTION public.vewport_guard_publication_delivery_v1();
      DROP TABLE public.agent_publication_commits; DROP FUNCTION public.vewport_guard_publication_commit_v1();
      ALTER TABLE public.agent_operations DROP CONSTRAINT "CK_agent_operations_result";
      ALTER TABLE public.agent_operations ADD CONSTRAINT "CK_agent_operations_result" CHECK (${previousResultCheck})`);
  }
}
