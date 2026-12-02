import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AgentDesignOperationResults1725000000000 implements MigrationInterface {
  name = 'AgentDesignOperationResults1725000000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE agent_operations ADD COLUMN result jsonb,
      ADD COLUMN completed_at timestamptz,
      ADD CONSTRAINT "CK_agent_operations_result" CHECK (
        (result IS NULL AND completed_at IS NULL) OR
        (result IS NOT NULL AND completed_at IS NOT NULL AND action = 'create_design'
          AND jsonb_typeof(result) = 'object' AND result->>'kind' = 'design'
          AND octet_length(result::text) <= 4096)
      );`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM agent_operations WHERE result IS NOT NULL) THEN
        RAISE EXCEPTION 'Creation recovery receipts remain; use a tested database restore';
      END IF;
    END $$;
    ALTER TABLE agent_operations DROP CONSTRAINT "CK_agent_operations_result",
      DROP COLUMN completed_at, DROP COLUMN result;`);
  }
}
