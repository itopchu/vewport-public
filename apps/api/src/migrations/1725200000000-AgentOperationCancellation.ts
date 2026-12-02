import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AgentOperationCancellation1725200000000 implements MigrationInterface {
  name = 'AgentOperationCancellation1725200000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE agent_operations ADD COLUMN cancelled_at timestamptz,
      ADD CONSTRAINT "CK_agent_operations_cancelled" CHECK (
        cancelled_at IS NULL OR (result IS NULL AND completed_at IS NULL
          AND cancelled_at >= created_at AND cancelled_at < retained_until)
      );`);
  }

  async down(runner: QueryRunner): Promise<void> {
    // Removing a terminal tombstone would make the same operation executable again.
    if (!runner.isTransactionActive) throw new Error('Cancellation rollback requires an exclusive database transaction');
    // Exclude cancellation writes before checking; ALTER's later lock is too late.
    await runner.query('LOCK TABLE agent_operations IN ACCESS EXCLUSIVE MODE;');
    await runner.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM agent_operations WHERE cancelled_at IS NOT NULL) THEN
        RAISE EXCEPTION 'Cancelled operation receipts remain; use a tested database restore';
      END IF;
    END $$;
    ALTER TABLE agent_operations DROP CONSTRAINT "CK_agent_operations_cancelled", DROP COLUMN cancelled_at;`);
  }
}
