import { TableCheck, TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';

export class ProtectedUploadSources1725500000000 implements MigrationInterface {
  name = 'ProtectedUploadSources1725500000000';

  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Protected source installation requires an active transaction');
    await runner.addColumn('public.media_contents', new TableColumn({ name: 'source_sha256', type: 'varchar', length: '64', isNullable: true }));
    await runner.createCheckConstraint('public.media_contents', new TableCheck({
      name: 'CK_media_contents_source_digest',
      expression: "source_sha256 IS NULL OR (source_sha256 ~ '^[a-f0-9]{64}$' AND file_size > 0 AND widget_bundle_keys IS NULL AND storage_key LIKE 'protected/' || organization_id::text || '/%')",
    }));
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Protected source rollback requires an active transaction');
    // The guard and DDL must exclude concurrent adoption in the same transaction.
    // Otherwise a digest could commit after the guard and be dropped by rollback.
    await runner.query('LOCK TABLE public.media_cleanup_jobs, public.media_contents IN ACCESS EXCLUSIVE MODE NOWAIT');
    const rows: unknown = await runner.query("SELECT EXISTS(SELECT 1 FROM public.media_contents WHERE source_sha256 IS NOT NULL) OR EXISTS(SELECT 1 FROM public.media_cleanup_jobs WHERE source_kind IN ('upload-adoption', 'upload-copy')) AS present");
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== 'object' || rows[0] === null || !('present' in rows[0]) || rows[0].present !== false) {
      throw new Error('Protected source records must be preserved; rollback requires an explicit data migration');
    }
    await runner.dropCheckConstraint('public.media_contents', 'CK_media_contents_source_digest');
    await runner.dropColumn('public.media_contents', 'source_sha256');
  }
}
