import { Table, TableCheck, TableForeignKey, TableIndex, type MigrationInterface, type QueryRunner } from 'typeorm';

export class DurableMediaProcessingDispatch1726300000000 implements MigrationInterface {
  name = 'DurableMediaProcessingDispatch1726300000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Processing dispatch installation requires an active transaction');
    await runner.createTable(new Table({ name: 'public.media_processing_dispatches', columns: [
      { name: 'content_id', type: 'uuid', isPrimary: true }, { name: 'organization_id', type: 'uuid' },
      { name: 'state', type: 'varchar', length: '32', default: "'pending'" }, { name: 'attempts', type: 'int', default: 0 },
      { name: 'attempt_token', type: 'uuid', isNullable: true },
      { name: 'next_attempt_at', type: 'timestamptz', default: 'now()' }, { name: 'last_reason', type: 'varchar', length: '32', isNullable: true },
      { name: 'created_at', type: 'timestamptz', default: 'now()' }, { name: 'updated_at', type: 'timestamptz', default: 'now()' },
    ], checks: [
      new TableCheck({ name: 'CK_media_processing_dispatch_state', expression: "state IN ('pending', 'awaiting-worker', 'blocked')" }),
      new TableCheck({ name: 'CK_media_processing_dispatch_attempts', expression: 'attempts >= 0 AND attempts <= 1000' }),
      new TableCheck({ name: 'CK_media_processing_dispatch_blocked', expression: "state <> 'blocked' OR attempt_token IS NULL" }),
      new TableCheck({ name: 'CK_media_processing_dispatch_reason', expression: "last_reason IS NULL OR last_reason IN ('queue-unavailable', 'job-failed', 'job-conflict', 'completion-unconfirmed', 'content-invalid')" }),
    ], foreignKeys: [new TableForeignKey({ name: 'FK_media_processing_dispatch_content', columnNames: ['content_id', 'organization_id'], referencedTableName: 'public.media_contents', referencedColumnNames: ['id', 'organization_id'], onDelete: 'CASCADE' })] }));
    await runner.createIndex('public.media_processing_dispatches', new TableIndex({ name: 'IDX_media_processing_dispatch_due', columnNames: ['next_attempt_at', 'content_id'] }));
    await runner.createIndex('public.media_processing_dispatches', new TableIndex({ name: 'IDX_media_processing_dispatch_org', columnNames: ['organization_id'] }));
  }
  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Processing dispatch rollback requires an active transaction');
    await runner.query('LOCK TABLE public.media_processing_dispatches IN ACCESS EXCLUSIVE MODE NOWAIT');
    const rows: unknown = await runner.query('SELECT EXISTS(SELECT 1 FROM public.media_processing_dispatches) AS present');
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== 'object' || rows[0] === null || !('present' in rows[0]) || rows[0].present !== false) throw new Error('Unresolved media processing delivery must be preserved before rollback');
    await runner.dropTable('public.media_processing_dispatches');
  }
}
