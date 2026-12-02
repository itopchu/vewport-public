import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Additive source candidate. No existing content/assignment or key is changed. */
export class AgentOperationReservations1724900000000 implements MigrationInterface {
  name = 'AgentOperationReservations1724900000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE agent_operations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id uuid NOT NULL CONSTRAINT "FK_agent_operations_org" REFERENCES organizations(id) ON DELETE CASCADE,
      created_by_user_id uuid NOT NULL,
      api_key_id uuid NOT NULL,
      client_nonce uuid NOT NULL,
      action varchar(24) NOT NULL,
      request_fingerprint varchar(64) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      retained_until timestamptz NOT NULL,
      CONSTRAINT "UQ_agent_operations_nonce" UNIQUE (organization_id, created_by_user_id, api_key_id, client_nonce),
      CONSTRAINT "CK_agent_operations_action" CHECK (action IN ('create_design','import_media','stage_widget','publish','restore')),
      CONSTRAINT "CK_agent_operations_fingerprint" CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
      CONSTRAINT "CK_agent_operations_retention" CHECK (created_at < expires_at AND expires_at <= retained_until)
    );
    CREATE INDEX "IDX_agent_operations_expiry" ON agent_operations(organization_id, expires_at);
    CREATE INDEX "IDX_agent_operations_retention" ON agent_operations(retained_until);
    CREATE INDEX "IDX_agent_operations_creator" ON agent_operations(created_by_user_id);
    CREATE INDEX "IDX_agent_operations_key" ON agent_operations(api_key_id);`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM agent_operations) THEN
        RAISE EXCEPTION 'Operation recovery records remain; use a tested database restore';
      END IF;
    END $$;
    DROP TABLE agent_operations;`);
  }
}
