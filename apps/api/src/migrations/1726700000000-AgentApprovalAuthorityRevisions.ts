import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Reuse the existing org generation for consent-relevant authority changes.
 * These are frozen schema names; do not import mutable entity metadata here.
 * Routine login/profile, key last-use and refresh rotation do not change consent.
 */
export class AgentApprovalAuthorityRevisions1726700000000 implements MigrationInterface {
  name = 'AgentApprovalAuthorityRevisions1726700000000';

  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Approval authority installation requires an active transaction');
    // Keep authority writers and plan inserts behind the same installation barrier.
    await runner.query(`LOCK TABLE public.organizations, public.memberships, public.users,
      public.api_keys, public.agent_publication_plans IN SHARE ROW EXCLUSIVE MODE`);
    await runner.query(`CREATE FUNCTION public.vewport_track_agent_approval_authority_v1()
      RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
      DECLARE source_org uuid; destination_org uuid; source_user uuid; destination_user uuid; affected_org uuid;
      BEGIN
        IF TG_TABLE_NAME = 'memberships' THEN
          IF TG_OP = 'UPDATE' AND
            ROW(OLD.id, OLD.organization_id, OLD.user_id, OLD.role, OLD.is_active)
              IS NOT DISTINCT FROM
            ROW(NEW.id, NEW.organization_id, NEW.user_id, NEW.role, NEW.is_active)
            THEN RETURN NEW; END IF;
          IF TG_OP <> 'INSERT' THEN source_org := OLD.organization_id; END IF;
          IF TG_OP <> 'DELETE' THEN destination_org := NEW.organization_id; END IF;
        ELSIF TG_TABLE_NAME = 'api_keys' THEN
          IF TG_OP = 'UPDATE' AND
            ROW(OLD.id, OLD.organization_id, OLD.created_by_user_id, OLD.scopes, OLD.revoked_at)
              IS NOT DISTINCT FROM
            ROW(NEW.id, NEW.organization_id, NEW.created_by_user_id, NEW.scopes, NEW.revoked_at)
            THEN RETURN NEW; END IF;
          IF TG_OP <> 'INSERT' THEN source_org := OLD.organization_id; END IF;
          IF TG_OP <> 'DELETE' THEN destination_org := NEW.organization_id; END IF;
        ELSIF TG_TABLE_NAME = 'users' THEN
          -- Compare authority fields directly. No password hash, credential or
          -- full source row is copied into the revision scope or an exception.
          IF ROW(OLD.id, OLD.disabled_at, OLD.deleted_at, OLD.must_set_password,
              OLD.email_verified, OLD.system_role, OLD.token_version, OLD.password_hash)
              IS NOT DISTINCT FROM
            ROW(NEW.id, NEW.disabled_at, NEW.deleted_at, NEW.must_set_password,
              NEW.email_verified, NEW.system_role, NEW.token_version, NEW.password_hash)
            THEN RETURN NEW; END IF;
          source_user := OLD.id;
          destination_user := NEW.id;
        ELSE
          RAISE EXCEPTION 'Unsupported approval authority source' USING ERRCODE = '23514';
        END IF;

        -- Membership/key rows supply their FK-bound tenant directly. A user has
        -- no tenant column: derive its old/new orgs from trusted parent rows,
        -- including inactive memberships and revoked keys. Removing membership
        -- or key rows has its own trigger, so teardown ordering cannot hide an
        -- earlier authority loss. Never follow an org that has been deleted.
        FOR affected_org IN
          SELECT candidate.organization_id
          FROM (
            SELECT source_org AS organization_id WHERE source_org IS NOT NULL
            UNION
            SELECT destination_org WHERE destination_org IS NOT NULL
            UNION
            SELECT membership.organization_id FROM public.memberships membership
              WHERE TG_TABLE_NAME = 'users' AND membership.user_id IN (source_user, destination_user)
            UNION
            SELECT api_key.organization_id FROM public.api_keys api_key
              WHERE TG_TABLE_NAME = 'users' AND api_key.created_by_user_id IN (source_user, destination_user)
          ) candidate
          JOIN public.organizations organization ON organization.id = candidate.organization_id
          ORDER BY candidate.organization_id
        LOOP
          -- The shared helper sorts/deduplicates and guards org existence. One
          -- scope per call respects its 12-scope cap without limiting the number
          -- of orgs an existing account may safely leave/delete or authenticate.
          PERFORM public.vewport_apply_publication_revisions_v1(jsonb_build_array(
            jsonb_build_object('org', affected_org, 'kind', 'organization', 'id', affected_org, 'op', 'touch')));
        END LOOP;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END $$;

      CREATE TRIGGER vewport_agent_approval_authority_insert_delete
        AFTER INSERT OR DELETE ON public.memberships FOR EACH ROW
        EXECUTE FUNCTION public.vewport_track_agent_approval_authority_v1();
      CREATE TRIGGER vewport_agent_approval_authority_update
        AFTER UPDATE OF id, organization_id, user_id, role, is_active ON public.memberships FOR EACH ROW
        EXECUTE FUNCTION public.vewport_track_agent_approval_authority_v1();
      CREATE TRIGGER vewport_agent_approval_authority_insert_delete
        AFTER INSERT OR DELETE ON public.api_keys FOR EACH ROW
        EXECUTE FUNCTION public.vewport_track_agent_approval_authority_v1();
      CREATE TRIGGER vewport_agent_approval_authority_update
        AFTER UPDATE OF id, organization_id, created_by_user_id, scopes, revoked_at ON public.api_keys FOR EACH ROW
        EXECUTE FUNCTION public.vewport_track_agent_approval_authority_v1();
      CREATE TRIGGER vewport_agent_approval_authority_update
        AFTER UPDATE OF id, disabled_at, deleted_at, must_set_password, email_verified,
          system_role, token_version, password_hash ON public.users FOR EACH ROW
        EXECUTE FUNCTION public.vewport_track_agent_approval_authority_v1();`);

    // Old plans cannot inherit authority history from before these triggers.
    // Keep their immutable snapshots unchanged; advance the org generation so
    // their existing context comparison requires an explicit new preparation.
    await runner.query(`DO $$ DECLARE affected_org uuid; BEGIN
      FOR affected_org IN
        SELECT DISTINCT plan.organization_id
        FROM public.agent_publication_plans plan
        JOIN public.organizations organization ON organization.id = plan.organization_id
        ORDER BY plan.organization_id
      LOOP
        PERFORM public.vewport_apply_publication_revisions_v1(jsonb_build_array(
          jsonb_build_object('org', affected_org, 'kind', 'organization', 'id', affected_org, 'op', 'touch')));
      END LOOP;
    END $$`);
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Approval authority rollback requires an active transaction');
    // Hold through trigger removal: concurrent preparation cannot appear after
    // the check and retain consent across an interval without authority tracking.
    await runner.query('LOCK TABLE public.agent_publication_plans IN ACCESS EXCLUSIVE MODE');
    const rows: unknown = await runner.query('SELECT EXISTS(SELECT 1 FROM public.agent_publication_plans) AS occupied');
    const row: unknown = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (!row || typeof row !== 'object' || !('occupied' in row) || row.occupied !== false) {
      throw new Error('Retained publication plans prevent approval authority rollback');
    }
    await runner.query(`LOCK TABLE public.memberships, public.users, public.api_keys IN SHARE ROW EXCLUSIVE MODE;
      DROP TRIGGER vewport_agent_approval_authority_insert_delete ON public.memberships;
      DROP TRIGGER vewport_agent_approval_authority_update ON public.memberships;
      DROP TRIGGER vewport_agent_approval_authority_insert_delete ON public.api_keys;
      DROP TRIGGER vewport_agent_approval_authority_update ON public.api_keys;
      DROP TRIGGER vewport_agent_approval_authority_update ON public.users;
      DROP FUNCTION public.vewport_track_agent_approval_authority_v1()`);
  }
}
