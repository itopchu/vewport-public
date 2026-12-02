import { Table, TableCheck, TableForeignKey, TableIndex, type MigrationInterface, type QueryRunner } from 'typeorm';

/** Additive and default-off: no backfill, existing receipt/mail path is preserved. */
export class BillingNoticeIntents1727200000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.createTable(new Table({ name: 'billing_notice_intents', columns: [
      { name: 'id', type: 'uuid', isPrimary: true, default: 'uuid_generate_v4()' },
      { name: 'organization_id', type: 'uuid' }, { name: 'source_event_id', type: 'uuid' }, { name: 'user_id', type: 'uuid' },
      { name: 'subscription_id', type: 'varchar', length: '255' }, { name: 'episode_at', type: 'timestamptz' },
      { name: 'grace_deadline', type: 'timestamptz' }, { name: 'kind', type: 'varchar', length: '16' },
      { name: 'state', type: 'varchar', length: '16', default: "'pending'" }, { name: 'attempts', type: 'int', default: '0' },
      { name: 'attempt_token', type: 'uuid', isNullable: true }, { name: 'next_attempt_at', type: 'timestamptz', default: 'now()' },
      { name: 'last_reason', type: 'varchar', length: '32', isNullable: true },
      { name: 'completed_at', type: 'timestamptz', isNullable: true }, { name: 'created_at', type: 'timestamptz', default: 'now()' },
    ], checks: [
      new TableCheck({ name: 'CK_billing_notice_kind', expression: "kind IN ('failed','action-required')" }),
      new TableCheck({ name: 'CK_billing_notice_state', expression: "state IN ('pending','sending','delivered','suppressed','exhausted','uncertain')" }),
      new TableCheck({ name: 'CK_billing_notice_attempts', expression: 'attempts BETWEEN 0 AND 20' }),
      new TableCheck({ name: 'CK_billing_notice_token', expression: "(state = 'sending') = (attempt_token IS NOT NULL)" }),
    ] }));
    for (const [name, columns, unique] of [
      ['UQ_billing_notice_episode_recipient', ['organization_id', 'subscription_id', 'episode_at', 'kind', 'user_id'], true],
      ['IDX_billing_notice_due', ['state', 'next_attempt_at'], false], ['IDX_billing_notice_org', ['organization_id'], false],
      ['IDX_billing_notice_user', ['user_id'], false], ['IDX_billing_notice_event', ['source_event_id'], false],
    ] as const) await runner.createIndex('billing_notice_intents', new TableIndex({ name, columnNames: [...columns], isUnique: unique }));
    for (const [name, column, table, onDelete] of [
      ['FK_billing_notice_org', 'organization_id', 'organizations', 'CASCADE'],
      ['FK_billing_notice_user', 'user_id', 'users', 'CASCADE'],
      ['FK_billing_notice_event', 'source_event_id', 'billing_events', 'NO ACTION'],
    ] as const) await runner.createForeignKey('billing_notice_intents', new TableForeignKey({ name, columnNames: [column],
      referencedTableName: table, referencedColumnNames: ['id'], onDelete }));
  }

  async down(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Billing notice removal requires an active transaction');
    await runner.query('LOCK TABLE billing_notice_intents IN ACCESS EXCLUSIVE MODE');
    const retained: unknown = await runner.query('SELECT 1 FROM billing_notice_intents LIMIT 1');
    if (!Array.isArray(retained) || retained.length > 0) throw new Error('Retained billing notice ownership prevents removal');
    await runner.dropTable('billing_notice_intents', true, true, true);
  }
}
