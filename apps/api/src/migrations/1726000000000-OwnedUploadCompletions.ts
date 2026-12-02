import { TableCheck, TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';

const finishFields = "(finish_operation_id IS NULL AND finish_started_at IS NULL AND finish_acknowledged_at IS NULL AND finish_etag IS NULL AND finish_version_id IS NULL AND finish_sha256 IS NULL AND finish_verified_at IS NULL) OR (state = 'prepared' AND transport_offset = expected_bytes AND write_operation_id IS NOT NULL AND write_acknowledged_at IS NOT NULL AND finish_operation_id IS NOT NULL AND finish_started_at IS NOT NULL AND finish_started_at >= write_acknowledged_at AND ((finish_acknowledged_at IS NULL AND finish_etag IS NULL AND finish_version_id IS NULL AND finish_sha256 IS NULL AND finish_verified_at IS NULL) OR (finish_acknowledged_at IS NOT NULL AND finish_acknowledged_at >= finish_started_at AND finish_etag IS NOT NULL AND length(finish_etag) BETWEEN 1 AND 1024 AND finish_etag !~ '[[:cntrl:]]' AND (finish_version_id IS NULL OR (length(finish_version_id) BETWEEN 1 AND 2048 AND finish_version_id !~ '[[:cntrl:]]')) AND ((finish_sha256 IS NULL AND finish_verified_at IS NULL) OR (finish_sha256 IS NOT NULL AND finish_sha256 ~ '^[a-f0-9]{64}$' AND finish_verified_at IS NOT NULL AND finish_verified_at >= finish_acknowledged_at)))))";

export class OwnedUploadCompletions1726000000000 implements MigrationInterface {
  name = 'OwnedUploadCompletions1726000000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Upload completion installation requires an active transaction');
    await runner.addColumns('public.media_upload_grants', [
      new TableColumn({ name: 'finish_operation_id', type: 'uuid', isNullable: true }),
      new TableColumn({ name: 'finish_started_at', type: 'timestamptz', isNullable: true }),
      new TableColumn({ name: 'finish_acknowledged_at', type: 'timestamptz', isNullable: true }),
      new TableColumn({ name: 'finish_etag', type: 'varchar', length: '1024', isNullable: true }),
      new TableColumn({ name: 'finish_version_id', type: 'varchar', length: '2048', isNullable: true }),
      new TableColumn({ name: 'finish_sha256', type: 'varchar', length: '64', isNullable: true }),
      new TableColumn({ name: 'finish_verified_at', type: 'timestamptz', isNullable: true }),
    ]);
    await runner.createCheckConstraint('public.media_upload_grants', new TableCheck({ name: 'CK_media_upload_grants_finish', expression: finishFields }));
  }
  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Upload completion rollback requires an active transaction');
    await runner.query('LOCK TABLE public.media_upload_grants IN ACCESS EXCLUSIVE MODE NOWAIT');
    const rows: unknown = await runner.query('SELECT EXISTS(SELECT 1 FROM public.media_upload_grants WHERE finish_operation_id IS NOT NULL OR finish_started_at IS NOT NULL OR finish_acknowledged_at IS NOT NULL OR finish_etag IS NOT NULL OR finish_version_id IS NOT NULL OR finish_sha256 IS NOT NULL OR finish_verified_at IS NOT NULL) AS present');
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== 'object' || rows[0] === null || !('present' in rows[0]) || rows[0].present !== false) throw new Error('Upload completion provenance must be preserved before rollback');
    await runner.dropCheckConstraint('public.media_upload_grants', 'CK_media_upload_grants_finish');
    await runner.dropColumns('public.media_upload_grants', ['finish_operation_id','finish_started_at','finish_acknowledged_at','finish_etag','finish_version_id','finish_sha256','finish_verified_at']);
  }
}
