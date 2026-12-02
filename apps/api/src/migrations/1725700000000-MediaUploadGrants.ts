import { Table, TableCheck, TableIndex, TableUnique, type MigrationInterface, type QueryRunner } from 'typeorm';

export class MediaUploadGrants1725700000000 implements MigrationInterface {
  name = 'MediaUploadGrants1725700000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Upload grant installation requires an active transaction');
    await runner.createTable(new Table({ name: 'media_upload_grants', schema: 'public', columns: [
      { name: 'id', type: 'uuid', isPrimary: true, default: 'uuid_generate_v4()' },
      { name: 'organization_id', type: 'uuid' }, { name: 'created_by_user_id', type: 'uuid' },
      { name: 'client_nonce', type: 'uuid' }, { name: 'request_fingerprint', type: 'varchar', length: '64' },
      { name: 'filename', type: 'varchar', length: '255' }, { name: 'mime_type', type: 'varchar', length: '128' },
      { name: 'expected_bytes', type: 'bigint' }, { name: 'generation', type: 'integer', default: '1' },
      { name: 'staging_prefix', type: 'varchar', length: '128' }, { name: 'state', type: 'varchar', length: '16' },
      { name: 'created_at', type: 'timestamptz', default: 'now()' }, { name: 'expires_at', type: 'timestamptz' },
      { name: 'closed_at', type: 'timestamptz', isNullable: true },
    ], uniques: [new TableUnique({ name: 'UQ_media_upload_grants_nonce', columnNames: ['organization_id','created_by_user_id','client_nonce'] })],
    indices: [new TableIndex({ name: 'IDX_media_upload_grants_org_state_expiry', columnNames: ['organization_id','state','expires_at'] }),
      new TableIndex({ name: 'IDX_media_upload_grants_creator', columnNames: ['organization_id','created_by_user_id'] })],
    checks: [
      new TableCheck({ name: 'CK_media_upload_grants_bytes', expression: 'expected_bytes BETWEEN 1 AND 5368709120' }),
      new TableCheck({ name: 'CK_media_upload_grants_fingerprint', expression: "request_fingerprint ~ '^[a-f0-9]{64}$'" }),
      new TableCheck({ name: 'CK_media_upload_grants_lifetime', expression: 'expires_at > created_at' }),
      new TableCheck({ name: 'CK_media_upload_grants_generation', expression: 'generation = 1' }),
      new TableCheck({ name: 'CK_media_upload_grants_prefix', expression: "staging_prefix = 'uploads/' || organization_id::text || '/' || id::text || '/1/'" }),
      new TableCheck({ name: 'CK_media_upload_grants_state', expression: "(state = 'reserved' AND closed_at IS NULL) OR (state IN ('cancelled','expired') AND closed_at IS NOT NULL AND closed_at >= created_at)" }),
    ] }));
  }
  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Upload grant rollback requires an active transaction');
    await runner.query('LOCK TABLE public.media_cleanup_jobs, public.media_upload_grants IN ACCESS EXCLUSIVE MODE NOWAIT');
    const rows: unknown = await runner.query("SELECT EXISTS(SELECT 1 FROM public.media_upload_grants) OR EXISTS(SELECT 1 FROM public.media_cleanup_jobs WHERE source_kind = 'upload-grant') AS present");
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== 'object' || rows[0] === null || !('present' in rows[0]) || rows[0].present !== false) throw new Error('Upload grant identity and ownership must be preserved before rollback');
    await runner.dropTable('public.media_upload_grants');
  }
}
