import { TableCheck, TableColumn, TableIndex, type MigrationInterface, type QueryRunner } from 'typeorm';

const adoptionFields = "(adoption_receipt_id IS NULL AND adoption_started_at IS NULL AND adopted_content_id IS NULL AND adopted_at IS NULL) OR (state = 'prepared' AND finish_verified_at IS NOT NULL AND adoption_receipt_id IS NOT NULL AND adoption_started_at IS NOT NULL AND adoption_started_at >= finish_verified_at AND ((adopted_content_id IS NULL AND adopted_at IS NULL) OR (adopted_content_id IS NOT NULL AND adopted_at IS NOT NULL AND adopted_at >= adoption_started_at)))";

export class ControlledUploadAdoptions1726100000000 implements MigrationInterface {
  name = 'ControlledUploadAdoptions1726100000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Upload adoption installation requires an active transaction');
    await runner.addColumns('public.media_upload_grants', [
      new TableColumn({ name: 'adoption_receipt_id', type: 'uuid', isNullable: true }),
      new TableColumn({ name: 'adoption_started_at', type: 'timestamptz', isNullable: true }),
      new TableColumn({ name: 'adopted_content_id', type: 'uuid', isNullable: true }),
      new TableColumn({ name: 'adopted_at', type: 'timestamptz', isNullable: true }),
    ]);
    await runner.createIndex('public.media_upload_grants', new TableIndex({ name: 'UQ_media_upload_grants_adoption_receipt', columnNames: ['adoption_receipt_id'], isUnique: true }));
    await runner.createCheckConstraint('public.media_upload_grants', new TableCheck({ name: 'CK_media_upload_grants_adoption', expression: adoptionFields }));
  }
  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Upload adoption rollback requires an active transaction');
    await runner.query('LOCK TABLE public.media_upload_grants IN ACCESS EXCLUSIVE MODE NOWAIT');
    const rows: unknown = await runner.query('SELECT EXISTS(SELECT 1 FROM public.media_upload_grants WHERE adoption_receipt_id IS NOT NULL OR adoption_started_at IS NOT NULL OR adopted_content_id IS NOT NULL OR adopted_at IS NOT NULL) AS present');
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== 'object' || rows[0] === null || !('present' in rows[0]) || rows[0].present !== false) throw new Error('Upload adoption provenance must be preserved before rollback');
    await runner.dropCheckConstraint('public.media_upload_grants', 'CK_media_upload_grants_adoption');
    await runner.dropIndex('public.media_upload_grants', 'UQ_media_upload_grants_adoption_receipt');
    await runner.dropColumns('public.media_upload_grants', ['adoption_receipt_id','adoption_started_at','adopted_content_id','adopted_at']);
  }
}
