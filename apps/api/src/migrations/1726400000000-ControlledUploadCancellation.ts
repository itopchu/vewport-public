import { TableCheck, TableColumn, TableIndex, type MigrationInterface, type QueryRunner } from 'typeorm';

export class ControlledUploadCancellation1726400000000 implements MigrationInterface {
  name = 'ControlledUploadCancellation1726400000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Cancellation installation requires an active transaction');
    await runner.addColumn('public.media_upload_grants', new TableColumn({ name: 'cancellation_requested_at', type: 'timestamptz', isNullable: true }));
    await runner.createIndex('public.media_upload_grants', new TableIndex({ name: 'IDX_media_upload_grants_cancellation', columnNames: ['organization_id', 'cancellation_requested_at'], where: 'cancellation_requested_at IS NOT NULL' }));
    await runner.createCheckConstraint('public.media_upload_grants', new TableCheck({ name: 'CK_media_upload_grants_cancellation', expression: "cancellation_requested_at IS NULL OR (state IN ('creating','prepared','uncertain') AND cancellation_requested_at >= created_at AND cancellation_requested_at >= transport_started_at AND adopted_at IS NULL)" }));
    await runner.query(`CREATE FUNCTION public.guard_upload_cancellation_fence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.cancellation_requested_at IS NOT NULL THEN RAISE EXCEPTION 'Cancellation provenance must be preserved' USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.cancellation_requested_at IS NOT NULL AND NEW.cancellation_requested_at IS DISTINCT FROM OLD.cancellation_requested_at THEN
    RAISE EXCEPTION 'Cancellation provenance must be preserved' USING ERRCODE = '23514';
  END IF;
  IF NEW.cancellation_requested_at IS NOT NULL THEN
    IF ROW(NEW.id,NEW.organization_id,NEW.created_by_user_id,NEW.client_nonce,NEW.request_fingerprint,NEW.filename,NEW.mime_type,NEW.expected_bytes,NEW.generation,NEW.staging_prefix,NEW.transport_attempt_id,NEW.transport_reserved_bytes)
       IS DISTINCT FROM ROW(OLD.id,OLD.organization_id,OLD.created_by_user_id,OLD.client_nonce,OLD.request_fingerprint,OLD.filename,OLD.mime_type,OLD.expected_bytes,OLD.generation,OLD.staging_prefix,OLD.transport_attempt_id,OLD.transport_reserved_bytes)
       OR ROW(NEW.write_operation_id,NEW.write_offset,NEW.write_bytes,NEW.write_sha256,NEW.write_started_at,NEW.finish_operation_id,NEW.finish_started_at,NEW.adoption_receipt_id,NEW.adoption_started_at)
       IS DISTINCT FROM ROW(OLD.write_operation_id,OLD.write_offset,OLD.write_bytes,OLD.write_sha256,OLD.write_started_at,OLD.finish_operation_id,OLD.finish_started_at,OLD.adoption_receipt_id,OLD.adoption_started_at)
       OR (OLD.multipart_upload_id IS NOT NULL AND NEW.multipart_upload_id IS DISTINCT FROM OLD.multipart_upload_id) THEN
      RAISE EXCEPTION 'Cancellation forbids new operation or owner identity' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$`);
    await runner.query('CREATE TRIGGER TR_media_upload_grants_cancellation BEFORE UPDATE OR DELETE ON public.media_upload_grants FOR EACH ROW EXECUTE FUNCTION public.guard_upload_cancellation_fence()');
  }
  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Cancellation rollback requires an active transaction');
    await runner.query('LOCK TABLE public.media_upload_grants IN ACCESS EXCLUSIVE MODE NOWAIT');
    const rows: unknown = await runner.query('SELECT EXISTS(SELECT 1 FROM public.media_upload_grants WHERE cancellation_requested_at IS NOT NULL) AS present');
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== 'object' || rows[0] === null || !('present' in rows[0]) || rows[0].present !== false) throw new Error('Cancellation provenance must be preserved before rollback');
    await runner.query('DROP TRIGGER TR_media_upload_grants_cancellation ON public.media_upload_grants');
    await runner.query('DROP FUNCTION public.guard_upload_cancellation_fence()');
    await runner.dropCheckConstraint('public.media_upload_grants', 'CK_media_upload_grants_cancellation');
    await runner.dropIndex('public.media_upload_grants', 'IDX_media_upload_grants_cancellation');
    await runner.dropColumn('public.media_upload_grants', 'cancellation_requested_at');
  }
}
