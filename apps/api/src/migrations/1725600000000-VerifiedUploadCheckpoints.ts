import { TableCheck, TableColumn, type MigrationInterface, type QueryRunner } from 'typeorm';

export class VerifiedUploadCheckpoints1725600000000 implements MigrationInterface {
  name = 'VerifiedUploadCheckpoints1725600000000';

  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Verified upload installation requires an active transaction');
    await runner.addColumns('public.media_cleanup_jobs', [
      new TableColumn({ name: 'verified_sha256', type: 'varchar', length: '64', isNullable: true }),
      new TableColumn({ name: 'verified_bytes', type: 'bigint', isNullable: true }),
    ]);
    await runner.createCheckConstraint('public.media_cleanup_jobs', new TableCheck({
      name: 'CK_media_cleanup_verified_upload',
      expression: "(verified_sha256 IS NULL AND verified_bytes IS NULL AND source_kind <> 'upload-verified') OR (source_kind IN ('upload-verified', 'upload-copy') AND verified_sha256 IS NOT NULL AND verified_sha256 ~ '^[a-f0-9]{64}$' AND verified_bytes IS NOT NULL AND verified_bytes BETWEEN 1 AND 9007199254740991)",
    }));
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Verified upload rollback requires an active transaction');
    await runner.query('LOCK TABLE public.media_cleanup_jobs IN ACCESS EXCLUSIVE MODE NOWAIT');
    const rows: unknown = await runner.query("SELECT EXISTS(SELECT 1 FROM public.media_cleanup_jobs WHERE source_kind = 'upload-verified' OR verified_sha256 IS NOT NULL OR verified_bytes IS NOT NULL) AS present");
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== 'object' || rows[0] === null || !('present' in rows[0]) || rows[0].present !== false) throw new Error('Verified upload checkpoints must be preserved; rollback requires an explicit data migration');
    await runner.dropCheckConstraint('public.media_cleanup_jobs', 'CK_media_cleanup_verified_upload');
    await runner.dropColumns('public.media_cleanup_jobs', ['verified_sha256', 'verified_bytes']);
  }
}
