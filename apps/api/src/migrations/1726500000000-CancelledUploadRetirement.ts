import { TableCheck, type MigrationInterface, type QueryRunner } from 'typeorm';

const previous = "(staging_cleanup_receipt_id IS NULL AND staging_closed_at IS NULL) OR (state = 'prepared' AND staging_cleanup_receipt_id IS NOT NULL AND staging_cleanup_receipt_id <> adoption_receipt_id AND staging_closed_at IS NOT NULL AND adopted_at IS NOT NULL AND staging_closed_at >= adopted_at AND adopted_content_id IS NOT NULL AND finish_verified_at IS NOT NULL AND finish_acknowledged_at IS NOT NULL AND write_acknowledged_at IS NOT NULL AND transport_offset = expected_bytes)";
const current = "((staging_cleanup_receipt_id IS NULL AND staging_closed_at IS NULL) OR (state = 'prepared' AND staging_cleanup_receipt_id IS NOT NULL AND staging_cleanup_receipt_id <> adoption_receipt_id AND staging_closed_at IS NOT NULL AND adopted_at IS NOT NULL AND staging_closed_at >= adopted_at AND adopted_content_id IS NOT NULL AND finish_verified_at IS NOT NULL AND finish_acknowledged_at IS NOT NULL AND write_acknowledged_at IS NOT NULL AND transport_offset = expected_bytes)) OR (state = 'prepared' AND staging_cleanup_receipt_id IS NOT NULL AND staging_cleanup_receipt_id IS DISTINCT FROM adoption_receipt_id AND staging_closed_at IS NOT NULL AND cancellation_requested_at IS NOT NULL AND staging_closed_at >= cancellation_requested_at AND adopted_at IS NULL AND adopted_content_id IS NULL AND transport_attempt_id IS NOT NULL AND multipart_upload_id IS NOT NULL AND transport_created_at IS NOT NULL AND (write_operation_id IS NULL OR write_acknowledged_at IS NOT NULL) AND (finish_operation_id IS NULL OR (finish_acknowledged_at IS NOT NULL AND finish_verified_at IS NOT NULL AND finish_sha256 IS NOT NULL)))";

export class CancelledUploadRetirement1726500000000 implements MigrationInterface {
  name = 'CancelledUploadRetirement1726500000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Cancelled retirement installation requires an active transaction');
    await runner.dropCheckConstraint('public.media_upload_grants', 'CK_media_upload_grants_staging_closed');
    await runner.createCheckConstraint('public.media_upload_grants', new TableCheck({ name: 'CK_media_upload_grants_staging_closed', expression: current }));
    await runner.query(`CREATE FUNCTION public.guard_cancelled_upload_retirement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancellation_requested_at IS NOT NULL AND OLD.staging_closed_at IS NOT NULL THEN
    IF ROW(NEW.staging_closed_at,NEW.staging_cleanup_receipt_id,NEW.transport_created_at,NEW.multipart_upload_id,NEW.transport_offset,NEW.write_operation_id,NEW.write_acknowledged_at,NEW.write_etag,NEW.finish_operation_id,NEW.finish_acknowledged_at,NEW.finish_etag,NEW.finish_version_id,NEW.finish_sha256,NEW.finish_verified_at,NEW.adoption_receipt_id,NEW.adoption_started_at)
       IS DISTINCT FROM ROW(OLD.staging_closed_at,OLD.staging_cleanup_receipt_id,OLD.transport_created_at,OLD.multipart_upload_id,OLD.transport_offset,OLD.write_operation_id,OLD.write_acknowledged_at,OLD.write_etag,OLD.finish_operation_id,OLD.finish_acknowledged_at,OLD.finish_etag,OLD.finish_version_id,OLD.finish_sha256,OLD.finish_verified_at,OLD.adoption_receipt_id,OLD.adoption_started_at) THEN
      RAISE EXCEPTION 'Cancelled writer closure provenance must be preserved' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$`);
    await runner.query('CREATE TRIGGER TR_media_upload_grants_cancelled_retirement BEFORE UPDATE ON public.media_upload_grants FOR EACH ROW EXECUTE FUNCTION public.guard_cancelled_upload_retirement()');
  }
  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Cancelled retirement rollback requires an active transaction');
    await runner.query('LOCK TABLE public.media_upload_grants IN ACCESS EXCLUSIVE MODE NOWAIT');
    const rows: unknown = await runner.query('SELECT EXISTS(SELECT 1 FROM public.media_upload_grants WHERE cancellation_requested_at IS NOT NULL AND (staging_closed_at IS NOT NULL OR staging_cleanup_receipt_id IS NOT NULL)) AS present');
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== 'object' || rows[0] === null || !('present' in rows[0]) || rows[0].present !== false) throw new Error('Cancelled closure provenance must be preserved before rollback');
    await runner.query('DROP TRIGGER TR_media_upload_grants_cancelled_retirement ON public.media_upload_grants');
    await runner.query('DROP FUNCTION public.guard_cancelled_upload_retirement()');
    await runner.dropCheckConstraint('public.media_upload_grants', 'CK_media_upload_grants_staging_closed');
    await runner.createCheckConstraint('public.media_upload_grants', new TableCheck({ name: 'CK_media_upload_grants_staging_closed', expression: previous }));
  }
}
