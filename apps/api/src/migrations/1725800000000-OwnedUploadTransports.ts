import { TableCheck, TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';

const pristineState = "(state = 'reserved' AND closed_at IS NULL) OR (state IN ('cancelled','expired') AND closed_at IS NOT NULL AND closed_at >= created_at)";
const transportState = pristineState + " OR (state IN ('creating','prepared','uncertain') AND closed_at IS NULL)";
const transportFields = "(state IN ('reserved','cancelled','expired') AND transport_attempt_id IS NULL AND transport_reserved_bytes IS NULL AND multipart_upload_id IS NULL AND transport_started_at IS NULL AND transport_created_at IS NULL) OR (state IN ('creating','prepared','uncertain') AND transport_attempt_id IS NOT NULL AND transport_reserved_bytes IS NOT NULL AND transport_reserved_bytes > expected_bytes AND transport_reserved_bytes <= 9007199254740991 AND transport_started_at IS NOT NULL AND transport_started_at >= created_at AND (multipart_upload_id IS NULL OR length(multipart_upload_id) BETWEEN 1 AND 2048) AND ((state = 'prepared' AND multipart_upload_id IS NOT NULL AND transport_created_at IS NOT NULL AND transport_created_at >= transport_started_at) OR (state IN ('creating','uncertain') AND transport_created_at IS NULL)))";

export class OwnedUploadTransports1725800000000 implements MigrationInterface {
  name = 'OwnedUploadTransports1725800000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Upload transport installation requires an active transaction');
    await runner.addColumns('public.media_upload_grants', [
      new TableColumn({ name: 'transport_attempt_id', type: 'uuid', isNullable: true }),
      new TableColumn({ name: 'transport_reserved_bytes', type: 'bigint', isNullable: true }),
      new TableColumn({ name: 'multipart_upload_id', type: 'varchar', length: '2048', isNullable: true }),
      new TableColumn({ name: 'transport_started_at', type: 'timestamptz', isNullable: true }),
      new TableColumn({ name: 'transport_created_at', type: 'timestamptz', isNullable: true }),
    ]);
    await runner.dropCheckConstraint('public.media_upload_grants', 'CK_media_upload_grants_state');
    await runner.createCheckConstraint('public.media_upload_grants', new TableCheck({ name: 'CK_media_upload_grants_state', expression: transportState }));
    await runner.createCheckConstraint('public.media_upload_grants', new TableCheck({ name: 'CK_media_upload_grants_transport', expression: transportFields }));
  }
  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Upload transport rollback requires an active transaction');
    await runner.query('LOCK TABLE public.media_cleanup_jobs, public.media_upload_grants IN ACCESS EXCLUSIVE MODE NOWAIT');
    const rows: unknown = await runner.query("SELECT EXISTS(SELECT 1 FROM public.media_upload_grants WHERE state IN ('creating','prepared','uncertain') OR transport_attempt_id IS NOT NULL OR transport_reserved_bytes IS NOT NULL OR multipart_upload_id IS NOT NULL OR transport_started_at IS NOT NULL OR transport_created_at IS NOT NULL) OR EXISTS(SELECT 1 FROM public.media_cleanup_jobs WHERE source_kind = 'upload-transport') AS present");
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== 'object' || rows[0] === null || !('present' in rows[0]) || rows[0].present !== false) throw new Error('Upload transport provenance and ownership must be preserved before rollback');
    await runner.dropCheckConstraint('public.media_upload_grants', 'CK_media_upload_grants_transport');
    await runner.dropCheckConstraint('public.media_upload_grants', 'CK_media_upload_grants_state');
    await runner.createCheckConstraint('public.media_upload_grants', new TableCheck({ name: 'CK_media_upload_grants_state', expression: pristineState }));
    await runner.dropColumns('public.media_upload_grants', ['transport_attempt_id','transport_reserved_bytes','multipart_upload_id','transport_started_at','transport_created_at']);
  }
}
