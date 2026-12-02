import type { MigrationInterface, QueryRunner } from 'typeorm';

// Frozen schema contract for this migration. Do not import future entity metadata.
const RESOURCES = [
  { table: 'organizations', kind: 'organization', org: 'id', ignored: ['updatedAt', 'last_active_at', 'activation_milestone_at', 'onboarding_completed_at', 'onboarding_profile', 'sample_content_seeded_at', 'attribution', 'referral_code', 'referred_by_org_id'], watched: ['id', 'name', 'slug', 'branding', 'plan', 'settings', 'limits', 'business_profile', 'stripe_customer_id', 'stripe_subscription_id', 'stripe_price_id', 'screen_addon_quantity', 'seat_addon_quantity', 'free_expires_at', 'content_purge_at', 'content_purged_at', 'past_due_since', 'dunning_stage', 'screen_quota_exceeded_since', 'suspended_at', 'suspended_reason', 'referral_storage_bonus_mb', 'disable_self_service_pairing', 'disconnect_pin_hash', 'default_content_playlist_id', 'domain_access_mode', 'is_platform', 'createdAt'] },
  { table: 'screens', kind: 'screen', org: 'organization_id', ignored: ['updated_at', 'status', 'token_hash', 'token_issued_at', 'last_seen_at', 'last_ip', 'user_agent', 'snapshot_key', 'snapshot_updated_at', 'snapshot_content_hash', 'snapshot_state'], watched: ['id', 'organization_id', 'site_id', 'name', 'slug', 'orientation', 'resolution_w', 'resolution_h', 'device_kind', 'capabilities', 'enabled', 'force_fullscreen', 'pairing_locked', 'disconnect_pin_hash', 'moderation_disabled_at', 'moderation_disabled_reason', 'created_by_user_id', 'current_group_id', 'current_playlist_id', 'current_kiosk_app_id', 'emergency_override_url', 'emergency_override_alert_id', 'is_sample', 'metadata', 'created_at'] },
  { table: 'designs', kind: 'design', org: 'organization_id', ignored: ['updated_at', 'thumbnail_url', 'last_edited_by_id'], watched: ['id', 'organization_id', 'name', 'description', 'tags', 'width', 'height', 'status', 'current_version', 'canvas_data', 'animation_data', 'is_sample', 'disabled_at', 'disabled_reason', 'created_by_id', 'created_at'] },
  { table: 'compositions', kind: 'composition', org: 'organization_id', ignored: ['updated_at', 'thumbnail_url', 'last_edited_by_id'], watched: ['id', 'organization_id', 'name', 'description', 'canvas_w', 'canvas_h', 'background_color', 'placements', 'audio_track', 'status', 'current_version', 'is_auto', 'is_sample', 'created_by_id', 'created_at'] },
  { table: 'playlists', kind: 'playlist', org: 'organization_id', ignored: ['updated_at', 'item_count', 'total_duration_seconds'], watched: ['id', 'organization_id', 'created_by_user_id', 'name', 'description', 'defaults', 'is_sample', 'created_at'] },
  { table: 'schedules', kind: 'schedule', org: 'organization_id', ignored: ['updated_at'], watched: ['id', 'organization_id', 'name', 'target_type', 'target_id', 'content_type', 'content_id', 'recurrence', 'starts_at', 'ends_at', 'start_time_of_day', 'end_time_of_day', 'days_of_week', 'monthly_day_of_month', 'monthly_last_day_of_month', 'timezone', 'priority', 'created_at', 'created_by_user_id'] },
  { table: 'screen_groups', kind: 'screen_group', org: 'organization_id', ignored: ['updated_at'], watched: ['id', 'organization_id', 'name', 'description', 'created_at'] },
  { table: 'media_assets', kind: 'media_asset', org: 'organization_id', ignored: ['updated_at', 'thumbnail_url'], watched: ['id', 'organization_id', 'file_name', 'original_name', 'media_type', 'mime_type', 'file_size', 'width', 'height', 'duration', 'url', 'storage_key', 'checksum_sha256', 'external_url', 'embed_provider', 'stream_protocol', 'tags', 'status', 'uploaded_by_user_id', 'renditions', 'hls_manifest_key', 'transcode_status', 'optimized_variants', 'embed_refresh_seconds', 'import_source', 'import_ref', 'derived_playlist_id', 'font_family', 'folder_id', 'content_id', 'is_sample', 'is_global', 'global_font_source', 'disabled_at', 'disabled_reason', 'created_at'] },
  { table: 'media_contents', kind: 'media_content', org: 'organization_id', ignored: ['updated_at', 'last_referenced_at', 'thumbnail_url'], watched: ['id', 'organization_id', 'checksum_sha256', 'is_immutable', 'immutable_sha256', 'storage_key', 'mime_type', 'file_size', 'widget_bundle_keys', 'widget_bundle_entry_key', 'widget_bundle_bytes_known', 'width', 'height', 'duration', 'renditions', 'hls_manifest_key', 'transcode_status', 'optimized_variants', 'status', 'created_at'] },
  { table: 'widget_plugins', kind: 'widget_plugin', org: 'organization_id', ignored: ['updated_at', 'revision', 'legacy_stored_bytes'], watched: ['id', 'organization_id', 'name', 'slug', 'version', 'bundle_content_id', 'entry_key', 'object_keys', 'manifest', 'mode', 'status', 'created_by_user_id', 'created_at'] },
  { table: 'stream_connections', kind: 'stream_connection', org: 'organization_id', ignored: ['updated_at', 'secret_hint'], watched: ['id', 'organization_id', 'media_asset_id', 'created_by_user_id', 'auth_type', 'username', 'header_name', 'refresh_endpoint', 'secret_ciphertext', 'created_at'] },
  { table: 'data_sources', kind: 'data_source', org: 'organization_id', ignored: ['updated_at', 'secret_hint'], watched: ['id', 'organization_id', 'created_by_user_id', 'name', 'kind', 'url', 'rows_path', 'fields', 'has_header', 'max_rows', 'auth_type', 'auth_header_name', 'secret_ciphertext', 'created_at'] },
  { table: 'alert_broadcasts', kind: 'alert_broadcast', org: 'organization_id', ignored: ['updated_at', 'screen_count', 'expiry_job_id', 'created_by_label'], watched: ['id', 'organization_id', 'scope', 'status', 'source', 'content_kind', 'content_design', 'content_url', 'content_media_url', 'content_with_sound', 'content_label', 'severity', 'message', 'source_template_id', 'target_group_ids', 'target_screen_ids', 'duration_sec', 'auto_restore', 'started_at', 'expires_at', 'cleared_at', 'created_by_user_id', 'created_at'] },
] as const;

const CHILDREN = [
  { table: 'playlist_items', kind: '', org: '', ignored: ['created_at', 'updated_at'], watched: ['id', 'playlist_id', 'composition_id', 'position', 'duration_seconds_override', 'transition_override', 'advance'] },
  { table: 'screen_group_members', kind: '', org: '', ignored: ['created_at'], watched: ['group_id', 'screen_id'] },
] as const;

export class PublicationResourceRevisions1725300000000 implements MigrationInterface {
  name = 'PublicationResourceRevisions1725300000000';

  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Publication revision installation requires an active transaction');
    // Block application writes until both bootstrap and integrity triggers exist.
    // These are fixed migration identifiers, never request-controlled SQL.
    await runner.query('LOCK TABLE ' + [...RESOURCES, ...CHILDREN].map(row => 'public."' + row.table + '"').join(', ') + ' IN SHARE ROW EXCLUSIVE MODE');
    await runner.query(`CREATE TABLE public.publication_resource_revisions (
      organization_id uuid NOT NULL,
      resource_kind varchar(32) NOT NULL,
      resource_id uuid NOT NULL,
      revision bigint NOT NULL DEFAULT 1,
      incarnation_id uuid NOT NULL DEFAULT gen_random_uuid(),
      CONSTRAINT "PK_publication_resource_revisions" PRIMARY KEY (organization_id, resource_kind, resource_id),
      CONSTRAINT "FK_publication_resource_revision_org" FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE,
      CONSTRAINT "CK_publication_resource_revision_positive" CHECK (revision > 0),
      CONSTRAINT "CK_publication_resource_revision_kind" CHECK (resource_kind IN ('organization','screen','design','composition','playlist','schedule','screen_group','media_asset','media_content','widget_plugin','stream_connection','data_source','alert_broadcast'))
    )`);
    for (const row of RESOURCES) {
      await runner.query('INSERT INTO public.publication_resource_revisions (organization_id, resource_kind, resource_id) SELECT "' + row.org + '", $1, id FROM public."' + row.table + '"', [row.kind]);
    }
    await runner.query(`CREATE FUNCTION public.vewport_apply_publication_revisions_v1(scopes jsonb)
    RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
    DECLARE change record;
    BEGIN
      IF jsonb_typeof(scopes) IS DISTINCT FROM 'array' OR jsonb_array_length(scopes) > 12 THEN
        RAISE EXCEPTION 'Invalid publication revision scope';
      END IF;
      -- All own/parent effects of one row event take the SAME ordered path.
      -- This bounds per-event work. It does not promise global multi-row deadlock freedom.
      FOR change IN
        SELECT (value->>'org')::uuid AS org_id, value->>'kind' AS kind,
          (value->>'id')::uuid AS resource_id,
          bool_or(value->>'op' = 'delete') AS remove
        FROM jsonb_array_elements(scopes)
        WHERE value->>'org' IS NOT NULL AND value->>'id' IS NOT NULL
        GROUP BY (value->>'org')::uuid, value->>'kind', (value->>'id')::uuid
        ORDER BY (value->>'org')::uuid, (value->>'kind') COLLATE "C", (value->>'id')::uuid
      LOOP
        IF change.remove THEN
          -- Re-creation gets a fresh incarnation, so an old revision can never
          -- authorize a different row even if a privileged import reuses its UUID.
          DELETE FROM public.publication_resource_revisions
          WHERE organization_id = change.org_id AND resource_kind = change.kind AND resource_id = change.resource_id;
        ELSE
          -- During an organization cascade, never recreate a counter after its org is gone.
          INSERT INTO public.publication_resource_revisions AS counters (organization_id, resource_kind, resource_id)
          SELECT change.org_id, change.kind, change.resource_id
          WHERE EXISTS (SELECT 1 FROM public.organizations WHERE id = change.org_id)
          ON CONFLICT (organization_id, resource_kind, resource_id)
          DO UPDATE SET revision = counters.revision + 1;
          -- bigint overflow aborts the business write; generations must never wrap.
        END IF;
      END LOOP;
    END $$`);
    await runner.query(`CREATE FUNCTION public.vewport_track_publication_resource_v1()
    RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
    DECLARE previous jsonb; current_row jsonb; source_row jsonb;
      scopes jsonb := '[]'::jsonb; own_kind text := TG_ARGV[0]; org_column text := TG_ARGV[1];
      ignored text[] := string_to_array(TG_ARGV[2], ','); parent_org uuid;
    BEGIN
      IF TG_OP <> 'INSERT' THEN previous := to_jsonb(OLD); END IF;
      IF TG_OP <> 'DELETE' THEN current_row := to_jsonb(NEW); END IF;
      -- UPDATE OF can fire even when a listed value is unchanged.
      IF TG_OP = 'UPDATE' AND (previous - ignored) IS NOT DISTINCT FROM (current_row - ignored) THEN RETURN NEW; END IF;
      IF own_kind <> '' THEN
        IF previous IS NOT NULL AND (TG_OP = 'DELETE'
          OR previous->>'id' IS DISTINCT FROM current_row->>'id'
          OR previous->>org_column IS DISTINCT FROM current_row->>org_column) THEN
          scopes := scopes || jsonb_build_array(jsonb_build_object('org', previous->>org_column, 'kind', own_kind, 'id', previous->>'id', 'op', 'delete'));
        END IF;
        IF current_row IS NOT NULL THEN
          scopes := scopes || jsonb_build_array(jsonb_build_object('org', current_row->>org_column, 'kind', own_kind, 'id', current_row->>'id', 'op', 'touch'));
        END IF;
      END IF;
      FOR source_row IN SELECT value FROM jsonb_array_elements(jsonb_build_array(previous, current_row)) WHERE value <> 'null'::jsonb
      LOOP
        -- Child rows have no org column. These internal integrity lookups derive
        -- the tenant from trusted FK parents; they never return customer data.
        IF TG_TABLE_NAME = 'playlist_items' THEN
          SELECT organization_id INTO parent_org FROM public.playlists WHERE id = (source_row->>'playlist_id')::uuid;
          IF FOUND THEN scopes := scopes || jsonb_build_array(jsonb_build_object('org', parent_org, 'kind', 'playlist', 'id', source_row->>'playlist_id', 'op', 'touch')); END IF;
        ELSIF TG_TABLE_NAME = 'screen_group_members' THEN
          SELECT organization_id INTO parent_org FROM public.screen_groups WHERE id = (source_row->>'group_id')::uuid;
          IF FOUND THEN scopes := scopes || jsonb_build_array(jsonb_build_object('org', parent_org, 'kind', 'screen_group', 'id', source_row->>'group_id', 'op', 'touch')); END IF;
          SELECT organization_id INTO parent_org FROM public.screens WHERE id = (source_row->>'screen_id')::uuid;
          IF FOUND THEN scopes := scopes || jsonb_build_array(jsonb_build_object('org', parent_org, 'kind', 'screen', 'id', source_row->>'screen_id', 'op', 'touch')); END IF;
        ELSIF TG_TABLE_NAME = 'schedules' THEN
          IF source_row->>'target_type' = 'screen' THEN
            SELECT organization_id INTO parent_org FROM public.screens WHERE id = (source_row->>'target_id')::uuid AND organization_id = (source_row->>'organization_id')::uuid;
            IF FOUND THEN scopes := scopes || jsonb_build_array(jsonb_build_object('org', parent_org, 'kind', 'screen', 'id', source_row->>'target_id', 'op', 'touch')); END IF;
          ELSIF source_row->>'target_type' = 'screen_group' THEN
            SELECT organization_id INTO parent_org FROM public.screen_groups WHERE id = (source_row->>'target_id')::uuid AND organization_id = (source_row->>'organization_id')::uuid;
            IF FOUND THEN scopes := scopes || jsonb_build_array(jsonb_build_object('org', parent_org, 'kind', 'screen_group', 'id', source_row->>'target_id', 'op', 'touch')); END IF;
          END IF;
        ELSIF TG_TABLE_NAME = 'stream_connections' THEN
          SELECT organization_id INTO parent_org FROM public.media_assets WHERE id = (source_row->>'media_asset_id')::uuid AND organization_id = (source_row->>'organization_id')::uuid;
          IF FOUND THEN scopes := scopes || jsonb_build_array(jsonb_build_object('org', parent_org, 'kind', 'media_asset', 'id', source_row->>'media_asset_id', 'op', 'touch')); END IF;
        ELSIF TG_TABLE_NAME = 'alert_broadcasts' THEN
          -- A newly inserted/retargeted alert can affect a screen before fan-out.
          -- Conservatively invalidate the org context, including ALL-scope phantoms.
          scopes := scopes || jsonb_build_array(jsonb_build_object('org', source_row->>'organization_id', 'kind', 'organization', 'id', source_row->>'organization_id', 'op', 'touch'));
        END IF;
      END LOOP;
      PERFORM public.vewport_apply_publication_revisions_v1(scopes);
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END $$`);
    for (const row of [...RESOURCES, ...CHILDREN]) {
      const table = 'public."' + row.table + '"';
      const args = "'" + [row.kind, row.org, row.ignored.join(',')].join("','") + "'";
      await runner.query('CREATE TRIGGER vewport_publication_revision_insert_delete AFTER INSERT OR DELETE ON ' + table
        + ' FOR EACH ROW EXECUTE FUNCTION public.vewport_track_publication_resource_v1(' + args + ')');
      await runner.query('CREATE TRIGGER vewport_publication_revision_update AFTER UPDATE OF ' + row.watched.map(column => '"' + column + '"').join(', ') + ' ON ' + table
        + ' FOR EACH ROW EXECUTE FUNCTION public.vewport_track_publication_resource_v1(' + args + ')');
    }
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Publication revision removal requires an active transaction');
    await runner.query('LOCK TABLE ' + [...RESOURCES, ...CHILDREN].map(row => 'public."' + row.table + '"').join(', ') + ', public.publication_resource_revisions, public.agent_operations IN ACCESS EXCLUSIVE MODE');
    // Resetting generations while reviewed plans/results exist could resurrect approval.
    // Future plan/delivery tables must participate even if their migrations were reverted first.
    await runner.query(`DO $$ DECLARE retained_table text; retained boolean; BEGIN
      IF EXISTS (SELECT 1 FROM public.agent_operations WHERE action IN ('publish', 'restore')) THEN
        RAISE EXCEPTION 'Publication operation identities remain; use a tested database restore';
      END IF;
      FOREACH retained_table IN ARRAY ARRAY['agent_publication_plans', 'agent_publication_deliveries'] LOOP
        IF to_regclass('public.' || retained_table) IS NOT NULL THEN
          EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE', retained_table);
          EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', retained_table) INTO retained;
          IF retained THEN RAISE EXCEPTION 'Publication state remains; use a tested database restore'; END IF;
        END IF;
      END LOOP;
    END $$`);
    for (const row of [...RESOURCES, ...CHILDREN]) {
      await runner.query('DROP TRIGGER vewport_publication_revision_insert_delete ON public."' + row.table + '"');
      await runner.query('DROP TRIGGER vewport_publication_revision_update ON public."' + row.table + '"');
    }
    await runner.query('DROP FUNCTION public.vewport_track_publication_resource_v1(); DROP FUNCTION public.vewport_apply_publication_revisions_v1(jsonb); DROP TABLE public.publication_resource_revisions');
  }
}
