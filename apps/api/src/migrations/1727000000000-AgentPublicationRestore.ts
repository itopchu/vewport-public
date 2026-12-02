import { TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';

const publicationResultCheck = "(result IS NULL AND completed_at IS NULL) OR (result IS NOT NULL AND completed_at IS NOT NULL AND jsonb_typeof(result) = 'object' AND ((action = 'create_design' AND COALESCE(result->>'kind','') = 'design') OR (action = 'import_media' AND COALESCE(result->>'kind','') = 'media') OR (action = 'publish' AND COALESCE(result->>'kind','') = 'publication')) AND octet_length(result::text) <= 4096)";
const restoreResultCheck = "(result IS NULL AND completed_at IS NULL) OR (result IS NOT NULL AND completed_at IS NOT NULL AND jsonb_typeof(result) = 'object' AND ((action = 'create_design' AND COALESCE(result->>'kind','') = 'design') OR (action = 'import_media' AND COALESCE(result->>'kind','') = 'media') OR (action = 'publish' AND COALESCE(result->>'kind','') = 'publication') OR (action = 'restore' AND COALESCE(result->>'kind','') = 'restore')) AND octet_length(result::text) <= 4096)";
const contextCheck = "jsonb_typeof(context) = 'object' AND stored_bytes > 0 AND stored_bytes <= 1048576";

/** Reuse the original publication functions without changing their frozen policy. */
async function publicationTriggers(runner: QueryRunner, filtered: boolean): Promise<void> {
  const planWhen = filtered ? "WHEN (NEW.kind = 'publication')" : '';
  const commitWhen = filtered ? "WHEN (NEW.record->>'kind' IS DISTINCT FROM 'restore')" : '';
  await runner.query(`DROP TRIGGER vewport_guard_publication_plan ON public.agent_publication_plans;
    CREATE TRIGGER vewport_guard_publication_plan BEFORE INSERT OR UPDATE ON public.agent_publication_plans
      FOR EACH ROW ${planWhen} EXECUTE FUNCTION public.vewport_guard_publication_plan_v1();
    DROP TRIGGER vewport_guard_publication_commit ON public.agent_publication_commits;
    DROP TRIGGER vewport_fence_publication_commit_at_commit ON public.agent_publication_commits;
    CREATE TRIGGER vewport_guard_publication_commit BEFORE INSERT OR UPDATE ON public.agent_publication_commits
      FOR EACH ROW ${commitWhen} EXECUTE FUNCTION public.vewport_guard_publication_commit_v1();
    CREATE CONSTRAINT TRIGGER vewport_fence_publication_commit_at_commit AFTER INSERT ON public.agent_publication_commits
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW ${commitWhen} EXECUTE FUNCTION public.vewport_guard_publication_commit_v1()`);
}

/** Separate consent and durable source ownership for guarded assignment restore. */
export class AgentPublicationRestore1727000000000 implements MigrationInterface {
  name = 'AgentPublicationRestore1727000000000';

  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Publication restore installation requires an active transaction');
    await runner.query(`LOCK TABLE public.agent_operations, public.agent_publication_plans,
      public.agent_publication_decisions, public.agent_publication_commits, public.agent_publication_deliveries IN SHARE ROW EXCLUSIVE MODE;
      ALTER TABLE public.agent_publication_plans
        ADD COLUMN kind varchar(16) NOT NULL DEFAULT 'publication',
        ALTER COLUMN draft_operation_id DROP NOT NULL,
        ADD COLUMN source_publication_operation_id uuid,
        ADD COLUMN restore jsonb;
      ALTER TABLE public.agent_publication_commits ADD CONSTRAINT "UQ_agent_publication_commits_id_org" UNIQUE(operation_id,organization_id);
      ALTER TABLE public.agent_publication_plans ADD CONSTRAINT "FK_agent_publication_plans_source"
        FOREIGN KEY(source_publication_operation_id,organization_id)
        REFERENCES public.agent_publication_commits(operation_id,organization_id)
        ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;
      CREATE INDEX "IDX_agent_publication_plans_source" ON public.agent_publication_plans(organization_id,source_publication_operation_id);
      ALTER TABLE public.agent_publication_plans ADD CONSTRAINT "CK_agent_publication_plans_kind" CHECK(
        (kind='publication' AND draft_operation_id IS NOT NULL AND source_publication_operation_id IS NULL AND restore IS NULL)
        OR (kind='restore' AND draft_operation_id IS NULL AND source_publication_operation_id IS NOT NULL AND restore IS NOT NULL AND jsonb_typeof(restore)='object'));
      ALTER TABLE public.agent_publication_plans DROP CONSTRAINT "CK_agent_publication_plans_context"`);
    await runner.dropColumn('public.agent_publication_plans', 'stored_bytes');
    await runner.addColumn('public.agent_publication_plans', new TableColumn({ name: 'stored_bytes', type: 'integer', isNullable: false,
      asExpression: 'octet_length(context::text) + COALESCE(octet_length(restore::text), 0)', generatedType: 'STORED' }));
    await runner.query(`ALTER TABLE public.agent_publication_plans ADD CONSTRAINT "CK_agent_publication_plans_context" CHECK(${contextCheck});
      ALTER TABLE public.agent_operations DROP CONSTRAINT "CK_agent_operations_result";
      ALTER TABLE public.agent_operations ADD CONSTRAINT "CK_agent_operations_result" CHECK(${restoreResultCheck})`);
    await publicationTriggers(runner, true);
    await runner.query(`CREATE FUNCTION public.vewport_guard_publication_restore_plan_v1() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE operation_row public.agent_operations%ROWTYPE; source_operation public.agent_operations%ROWTYPE;
        source_commit public.agent_publication_commits%ROWTYPE; destination jsonb;
      BEGIN
        IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'Prepared restore plans are immutable' USING ERRCODE='23514'; END IF;
        SELECT * INTO operation_row FROM public.agent_operations WHERE id=NEW.id AND organization_id=NEW.organization_id FOR SHARE;
        IF NOT FOUND OR operation_row.action <> 'restore' OR operation_row.result IS NOT NULL OR operation_row.completed_at IS NOT NULL
          OR operation_row.cancelled_at IS NOT NULL OR operation_row.created_by_user_id <> NEW.created_by_user_id OR operation_row.api_key_id <> NEW.api_key_id
          OR operation_row.expires_at <= clock_timestamp() OR operation_row.retained_until <= clock_timestamp()
          OR NEW.expires_at <> operation_row.expires_at OR NEW.created_at < operation_row.created_at OR NEW.created_at >= NEW.expires_at
          THEN RAISE EXCEPTION 'Restore identity is unavailable' USING ERRCODE='23514'; END IF;
        SELECT * INTO source_operation FROM public.agent_operations
          WHERE id=NEW.source_publication_operation_id AND organization_id=NEW.organization_id FOR SHARE;
        IF NOT FOUND OR source_operation.action <> 'publish' OR source_operation.result->>'kind' IS DISTINCT FROM 'publication'
          OR source_operation.completed_at IS NULL OR source_operation.cancelled_at IS NOT NULL
          OR source_operation.created_by_user_id <> NEW.created_by_user_id OR source_operation.api_key_id <> NEW.api_key_id
          THEN RAISE EXCEPTION 'Restore source owner is unavailable' USING ERRCODE='23514'; END IF;
        SELECT * INTO source_commit FROM public.agent_publication_commits
          WHERE operation_id=NEW.source_publication_operation_id AND organization_id=NEW.organization_id FOR SHARE;
        IF NOT FOUND OR source_commit.record->>'kind' IS NOT DISTINCT FROM 'restore'
          OR source_commit.record->>'screenId' IS DISTINCT FROM NEW.screen_id::text
          OR source_commit.record->>'planId' IS DISTINCT FROM source_operation.id::text
          OR source_operation.result->'publication'->>'screenId' IS DISTINCT FROM NEW.screen_id::text
          OR source_operation.result->'publication'->>'state' IS DISTINCT FROM 'committed'
          OR NEW.restore->>'publicationOperationId' IS DISTINCT FROM NEW.source_publication_operation_id::text
          OR NEW.restore->>'sourceCommitSha256' IS DISTINCT FROM NEW.draft_sha256
          OR NEW.restore->>'sourceCommittedAt' IS DISTINCT FROM source_commit.record->>'committedAt'
          OR source_commit.record->>'committedAt' IS DISTINCT FROM source_operation.result->'publication'->>'committedAt'
          OR jsonb_typeof(source_commit.record->'priorAssignment') IS DISTINCT FROM 'object'
          OR COALESCE(jsonb_typeof(source_commit.record->'priorAssignment'->'playlistId'),'') NOT IN ('string','null')
          OR source_commit.record->'priorAssignment'->'groupId' IS DISTINCT FROM 'null'::jsonb
          OR source_commit.record->'priorAssignment'->'kioskAppId' IS DISTINCT FROM 'null'::jsonb
          OR NEW.context->'target'->>'id' IS DISTINCT FROM NEW.screen_id::text
          THEN RAISE EXCEPTION 'Restore source/context is unavailable' USING ERRCODE='23514'; END IF;
        destination := NEW.restore->'destination';
        IF jsonb_typeof(destination) IS DISTINCT FROM 'object'
          OR destination->'playlistId' IS DISTINCT FROM source_commit.record->'priorAssignment'->'playlistId'
          OR (destination->'playlistId'='null'::jsonb AND destination->>'mode' IS DISTINCT FROM 'inherit')
          OR (destination->'playlistId'<>'null'::jsonb AND destination->>'mode' IS DISTINCT FROM 'playlist')
          OR COALESCE(jsonb_typeof(destination->'playlistName'),'') NOT IN ('string','null')
          THEN RAISE EXCEPTION 'Restore destination differs from original assignment' USING ERRCODE='23514'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER vewport_guard_publication_restore_plan BEFORE INSERT OR UPDATE ON public.agent_publication_plans
        FOR EACH ROW WHEN (NEW.kind='restore') EXECUTE FUNCTION public.vewport_guard_publication_restore_plan_v1();

      CREATE FUNCTION public.vewport_guard_publication_restore_commit_v1() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE operation_row public.agent_operations%ROWTYPE; plan_row public.agent_publication_plans%ROWTYPE;
        decision_row public.agent_publication_decisions%ROWTYPE; restored jsonb;
      BEGIN
        IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'Restore commits are immutable' USING ERRCODE='23514'; END IF;
        SELECT * INTO operation_row FROM public.agent_operations WHERE id=NEW.operation_id AND organization_id=NEW.organization_id FOR UPDATE;
        IF NOT FOUND OR operation_row.action <> 'restore' OR operation_row.completed_at IS NULL OR operation_row.cancelled_at IS NOT NULL
          OR operation_row.result->>'kind' IS DISTINCT FROM 'restore'
          OR operation_row.expires_at <= clock_timestamp() OR operation_row.retained_until <= clock_timestamp()
          THEN RAISE EXCEPTION 'Restore operation is unavailable' USING ERRCODE='23514'; END IF;
        SELECT * INTO plan_row FROM public.agent_publication_plans WHERE id=NEW.operation_id AND organization_id=NEW.organization_id FOR SHARE;
        IF NOT FOUND OR plan_row.kind <> 'restore' OR plan_row.expires_at <= clock_timestamp()
          OR plan_row.created_by_user_id <> operation_row.created_by_user_id OR plan_row.api_key_id <> operation_row.api_key_id
          THEN RAISE EXCEPTION 'Restore plan is unavailable' USING ERRCODE='23514'; END IF;
        SELECT * INTO decision_row FROM public.agent_publication_decisions
          WHERE plan_id=NEW.operation_id AND organization_id=NEW.organization_id ORDER BY sequence DESC LIMIT 1 FOR SHARE;
        IF NOT FOUND OR decision_row.decision <> 'approved' OR decision_row.expires_at <= clock_timestamp()
          OR decision_row.context_sha256 <> plan_row.context_sha256 OR decision_row.draft_sha256 <> plan_row.draft_sha256
          THEN RAISE EXCEPTION 'Restore approval is unavailable' USING ERRCODE='23514'; END IF;
        restored := jsonb_build_object('playlistId',plan_row.restore->'destination'->'playlistId','groupId',NULL,'kioskAppId',NULL);
        IF NEW.record->>'format' IS DISTINCT FROM '1' OR NEW.record->>'kind' IS DISTINCT FROM 'restore'
          OR NEW.record->>'planId' IS DISTINCT FROM NEW.operation_id::text
          OR NEW.record->>'approvedDecisionId' IS DISTINCT FROM decision_row.id::text
          OR NEW.record->>'reviewerUserId' IS DISTINCT FROM decision_row.reviewer_user_id::text
          OR NEW.record->>'publicationOperationId' IS DISTINCT FROM plan_row.source_publication_operation_id::text
          OR NEW.record->>'screenId' IS DISTINCT FROM plan_row.screen_id::text
          OR NEW.record->>'contextSha256' IS DISTINCT FROM plan_row.context_sha256 OR NEW.record->>'draftSha256' IS DISTINCT FROM plan_row.draft_sha256
          OR NEW.record->'priorAssignment' IS DISTINCT FROM plan_row.context->'priorAssignment'
          OR NEW.record->'restoredAssignment' IS DISTINCT FROM restored
          OR jsonb_typeof(NEW.record->'afterRevisions') IS DISTINCT FROM 'array'
          OR jsonb_array_length(NEW.record->'afterRevisions') NOT BETWEEN 1 AND 512
          OR operation_row.result->'restore'->>'state' IS DISTINCT FROM 'committed'
          OR operation_row.result->'restore'->>'planId' IS DISTINCT FROM NEW.operation_id::text
          OR operation_row.result->'restore'->>'deliveryIntentId' IS DISTINCT FROM NEW.operation_id::text
          OR operation_row.result->'restore'->>'approvedDecisionId' IS DISTINCT FROM decision_row.id::text
          OR operation_row.result->'restore'->>'publicationOperationId' IS DISTINCT FROM plan_row.source_publication_operation_id::text
          OR operation_row.result->'restore'->>'screenId' IS DISTINCT FROM plan_row.screen_id::text
          OR operation_row.result->'restore'->'playlistId' IS DISTINCT FROM restored->'playlistId'
          OR operation_row.result->'restore'->>'committedAt' IS DISTINCT FROM NEW.record->>'committedAt'
          OR (NEW.record->>'committedAt')::timestamptz IS DISTINCT FROM operation_row.completed_at
          THEN RAISE EXCEPTION 'Restore commit differs from approval or receipt' USING ERRCODE='23514'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER vewport_guard_publication_restore_commit BEFORE INSERT OR UPDATE ON public.agent_publication_commits
        FOR EACH ROW WHEN (NEW.record->>'kind'='restore') EXECUTE FUNCTION public.vewport_guard_publication_restore_commit_v1();
      CREATE CONSTRAINT TRIGGER vewport_fence_publication_restore_commit_at_commit AFTER INSERT ON public.agent_publication_commits
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.record->>'kind'='restore')
        EXECUTE FUNCTION public.vewport_guard_publication_restore_commit_v1()`);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Publication restore rollback requires an active transaction');
    await runner.query(`LOCK TABLE public.agent_operations, public.agent_publication_plans,
      public.agent_publication_decisions, public.agent_publication_commits, public.agent_publication_deliveries IN ACCESS EXCLUSIVE MODE`);
    const rows: unknown = await runner.query(`SELECT EXISTS(SELECT 1 FROM public.agent_publication_plans WHERE kind='restore')
      OR EXISTS(SELECT 1 FROM public.agent_operations WHERE result->>'kind'='restore')
      OR EXISTS(SELECT 1 FROM public.agent_publication_commits WHERE record->>'kind'='restore') AS occupied`);
    const row: unknown = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (!row || typeof row !== 'object' || !('occupied' in row) || row.occupied !== false)
      throw new Error('Retained restore records prevent rollback');
    await runner.query(`DROP TRIGGER vewport_guard_publication_restore_plan ON public.agent_publication_plans;
      DROP TRIGGER vewport_guard_publication_restore_commit ON public.agent_publication_commits;
      DROP TRIGGER vewport_fence_publication_restore_commit_at_commit ON public.agent_publication_commits;
      DROP FUNCTION public.vewport_guard_publication_restore_plan_v1();
      DROP FUNCTION public.vewport_guard_publication_restore_commit_v1()`);
    await publicationTriggers(runner, false);
    await runner.query('ALTER TABLE public.agent_publication_plans DROP CONSTRAINT "CK_agent_publication_plans_context"');
    await runner.dropColumn('public.agent_publication_plans', 'stored_bytes');
    await runner.addColumn('public.agent_publication_plans', new TableColumn({ name: 'stored_bytes', type: 'integer', isNullable: false,
      asExpression: 'octet_length(context::text)', generatedType: 'STORED' }));
    await runner.query(`ALTER TABLE public.agent_publication_plans ADD CONSTRAINT "CK_agent_publication_plans_context" CHECK(${contextCheck});
      ALTER TABLE public.agent_publication_plans DROP CONSTRAINT "FK_agent_publication_plans_source";
      DROP INDEX public."IDX_agent_publication_plans_source";
      ALTER TABLE public.agent_publication_plans DROP CONSTRAINT "CK_agent_publication_plans_kind",
        ALTER COLUMN draft_operation_id SET NOT NULL, DROP COLUMN restore, DROP COLUMN source_publication_operation_id, DROP COLUMN kind;
      ALTER TABLE public.agent_publication_commits DROP CONSTRAINT "UQ_agent_publication_commits_id_org";
      ALTER TABLE public.agent_operations DROP CONSTRAINT "CK_agent_operations_result";
      ALTER TABLE public.agent_operations ADD CONSTRAINT "CK_agent_operations_result" CHECK(${publicationResultCheck})`);
  }
}
