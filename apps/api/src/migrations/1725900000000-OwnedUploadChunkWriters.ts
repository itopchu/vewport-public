import { TableCheck, TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';

const writerFields = "transport_offset BETWEEN 0 AND expected_bytes AND ((transport_offset = 0 AND write_operation_id IS NULL AND write_offset IS NULL AND write_bytes IS NULL AND write_sha256 IS NULL AND write_started_at IS NULL AND write_acknowledged_at IS NULL AND write_etag IS NULL) OR (state = 'prepared' AND write_operation_id IS NOT NULL AND write_offset IS NOT NULL AND write_offset >= 0 AND write_offset < expected_bytes AND write_offset % 5242880 = 0 AND write_bytes IS NOT NULL AND write_bytes = LEAST(5242880, expected_bytes - write_offset) AND write_sha256 IS NOT NULL AND write_sha256 ~ '^[a-f0-9]{64}$' AND write_started_at IS NOT NULL AND write_started_at >= transport_created_at AND ((write_acknowledged_at IS NULL AND write_etag IS NULL AND transport_offset = write_offset) OR (write_acknowledged_at IS NOT NULL AND write_acknowledged_at >= write_started_at AND write_etag IS NOT NULL AND length(write_etag) BETWEEN 1 AND 1024 AND write_etag !~ '[[:cntrl:]]' AND transport_offset = write_offset + write_bytes))))";

export class OwnedUploadChunkWriters1725900000000 implements MigrationInterface {
  name = 'OwnedUploadChunkWriters1725900000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Upload writer installation requires an active transaction');
    await runner.addColumns('public.media_upload_grants', [
      new TableColumn({ name: 'transport_offset', type: 'bigint', default: '0' }),
      new TableColumn({ name: 'write_operation_id', type: 'uuid', isNullable: true }),
      new TableColumn({ name: 'write_offset', type: 'bigint', isNullable: true }),
      new TableColumn({ name: 'write_bytes', type: 'integer', isNullable: true }),
      new TableColumn({ name: 'write_sha256', type: 'varchar', length: '64', isNullable: true }),
      new TableColumn({ name: 'write_started_at', type: 'timestamptz', isNullable: true }),
      new TableColumn({ name: 'write_acknowledged_at', type: 'timestamptz', isNullable: true }),
      new TableColumn({ name: 'write_etag', type: 'varchar', length: '1024', isNullable: true }),
    ]);
    await runner.createCheckConstraint('public.media_upload_grants', new TableCheck({ name: 'CK_media_upload_grants_write', expression: writerFields }));
  }
  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Upload writer rollback requires an active transaction');
    await runner.query('LOCK TABLE public.media_upload_grants IN ACCESS EXCLUSIVE MODE NOWAIT');
    const rows: unknown = await runner.query('SELECT EXISTS(SELECT 1 FROM public.media_upload_grants WHERE transport_offset <> 0 OR write_operation_id IS NOT NULL OR write_offset IS NOT NULL OR write_bytes IS NOT NULL OR write_sha256 IS NOT NULL OR write_started_at IS NOT NULL OR write_acknowledged_at IS NOT NULL OR write_etag IS NOT NULL) AS present');
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== 'object' || rows[0] === null || !('present' in rows[0]) || rows[0].present !== false) throw new Error('Upload writer provenance must be preserved before rollback');
    await runner.dropCheckConstraint('public.media_upload_grants', 'CK_media_upload_grants_write');
    await runner.dropColumns('public.media_upload_grants', ['transport_offset','write_operation_id','write_offset','write_bytes','write_sha256','write_started_at','write_acknowledged_at','write_etag']);
  }
}
