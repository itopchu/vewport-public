import type { MigrationInterface, QueryRunner } from 'typeorm';

// Frozen screen schema and existing v1 exclusions. Only three documented
// diagnostic metadata keys are excluded; unknown keys remain semantic.
const ignored = ['updated_at', 'status', 'token_hash', 'token_issued_at', 'last_seen_at', 'last_ip', 'user_agent', 'snapshot_key', 'snapshot_updated_at', 'snapshot_content_hash', 'snapshot_state'];
const watched = ['id', 'organization_id', 'site_id', 'name', 'slug', 'orientation', 'resolution_w', 'resolution_h', 'device_kind', 'capabilities', 'enabled', 'force_fullscreen', 'pairing_locked', 'disconnect_pin_hash', 'moderation_disabled_at', 'moderation_disabled_reason', 'created_by_user_id', 'current_group_id', 'current_playlist_id', 'current_kiosk_app_id', 'emergency_override_url', 'emergency_override_alert_id', 'is_sample', 'metadata', 'created_at'];
const trigger = 'CREATE TRIGGER vewport_publication_revision_update AFTER UPDATE OF '
  + watched.map(column => '"' + column + '"').join(', ') + ' ON public.screens FOR EACH ROW EXECUTE FUNCTION ';

export class ScreenTelemetryPublicationRevisions1727100000000 implements MigrationInterface {
  name = 'ScreenTelemetryPublicationRevisions1727100000000';

  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Screen revision installation requires an active transaction');
    await runner.query('LOCK TABLE public.screens, public.publication_resource_revisions IN SHARE ROW EXCLUSIVE MODE');
    await runner.query(`CREATE FUNCTION public.vewport_track_screen_publication_update_v2()
      RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
      DECLARE previous jsonb; current_row jsonb; scopes jsonb := '[]'::jsonb;
        telemetry text[] := ARRAY['deviceModel','osVersion','appVersion'];
      BEGIN
        IF TG_OP <> 'UPDATE' OR TG_TABLE_NAME <> 'screens' THEN
          RAISE EXCEPTION 'Unsupported screen revision source' USING ERRCODE = '23514';
        END IF;
        previous := to_jsonb(OLD) - string_to_array(TG_ARGV[0], ',');
        current_row := to_jsonb(NEW) - string_to_array(TG_ARGV[0], ',');
        -- Preserve null/scalar/array distinctions. Never normalize arbitrary
        -- metadata to an empty object or discard legacy playhead/unknown keys.
        IF jsonb_typeof(previous->'metadata') = 'object' THEN
          previous := jsonb_set(previous, '{metadata}', (previous->'metadata') - telemetry);
        END IF;
        IF jsonb_typeof(current_row->'metadata') = 'object' THEN
          current_row := jsonb_set(current_row, '{metadata}', (current_row->'metadata') - telemetry);
        END IF;
        IF previous IS NOT DISTINCT FROM current_row THEN RETURN NEW; END IF;
        IF OLD.id IS DISTINCT FROM NEW.id OR OLD.organization_id IS DISTINCT FROM NEW.organization_id THEN
          scopes := scopes || jsonb_build_array(jsonb_build_object(
            'org', OLD.organization_id, 'kind', 'screen', 'id', OLD.id, 'op', 'delete'));
        END IF;
        scopes := scopes || jsonb_build_array(jsonb_build_object(
          'org', NEW.organization_id, 'kind', 'screen', 'id', NEW.id, 'op', 'touch'));
        PERFORM public.vewport_apply_publication_revisions_v1(scopes);
        RETURN NEW;
      END $$`);
    await runner.query('DROP TRIGGER vewport_publication_revision_update ON public.screens');
    await runner.query(trigger + "public.vewport_track_screen_publication_update_v2('" + ignored.join(',') + "')");
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Screen revision rollback requires an active transaction');
    await runner.query('LOCK TABLE public.screens, public.publication_resource_revisions IN SHARE ROW EXCLUSIVE MODE');
    await runner.query('DROP TRIGGER vewport_publication_revision_update ON public.screens');
    await runner.query(trigger + "public.vewport_track_publication_resource_v1('screen','organization_id','" + ignored.join(',') + "')");
    await runner.query('DROP FUNCTION public.vewport_track_screen_publication_update_v2()');
  }
}
