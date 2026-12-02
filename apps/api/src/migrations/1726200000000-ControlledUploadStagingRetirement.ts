import { TableCheck, TableColumn, TableIndex, type MigrationInterface, type QueryRunner } from 'typeorm';

const closedStaging = "(staging_cleanup_receipt_id IS NULL AND staging_closed_at IS NULL) OR (state = 'prepared' AND staging_cleanup_receipt_id IS NOT NULL AND staging_cleanup_receipt_id <> adoption_receipt_id AND staging_closed_at IS NOT NULL AND adopted_at IS NOT NULL AND staging_closed_at >= adopted_at AND adopted_content_id IS NOT NULL AND finish_verified_at IS NOT NULL AND finish_acknowledged_at IS NOT NULL AND write_acknowledged_at IS NOT NULL AND transport_offset = expected_bytes)";

export class ControlledUploadStagingRetirement1726200000000 implements MigrationInterface {
  name = 'ControlledUploadStagingRetirement1726200000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Staging retirement installation requires an active transaction');
    await runner.addColumns('public.media_upload_grants', [
      new TableColumn({ name: 'staging_cleanup_receipt_id', type: 'uuid', isNullable: true }),
      new TableColumn({ name: 'staging_closed_at', type: 'timestamptz', isNullable: true }),
    ]);
    await runner.createIndex('public.media_upload_grants', new TableIndex({ name: 'UQ_media_upload_grants_staging_receipt', columnNames: ['staging_cleanup_receipt_id'], isUnique: true }));
    await runner.createCheckConstraint('public.media_upload_grants', new TableCheck({ name: 'CK_media_upload_grants_staging_closed', expression: closedStaging }));
  }
  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Staging retirement rollback requires an active transaction');
    await runner.query('LOCK TABLE public.media_upload_grants IN ACCESS EXCLUSIVE MODE NOWAIT');
    const rows: unknown = await runner.query('SELECT EXISTS(SELECT 1 FROM public.media_upload_grants WHERE staging_cleanup_receipt_id IS NOT NULL OR staging_closed_at IS NOT NULL) AS present');
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== 'object' || rows[0] === null || !('present' in rows[0]) || rows[0].present !== false) throw new Error('Closed staging provenance must be preserved before rollback');
    await runner.dropCheckConstraint('public.media_upload_grants', 'CK_media_upload_grants_staging_closed');
    await runner.dropIndex('public.media_upload_grants', 'UQ_media_upload_grants_staging_receipt');
    await runner.dropColumns('public.media_upload_grants', ['staging_cleanup_receipt_id', 'staging_closed_at']);
  }
}
