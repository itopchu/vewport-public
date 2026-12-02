import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Optional disconnect PIN (pairing-redesign P2.4).
 *
 * Adds one additive, NULLABLE column to `organizations`:
 *
 *  - `disconnect_pin_hash` varchar(128) NULL — the bcrypt hash of the org's
 *    optional disconnect PIN. When set, the on-device disconnect button must
 *    collect the PIN and the server verify it (`POST /v1/player/verify-disconnect-pin`)
 *    before a screen unpairs. NULL (the default, and the value backfilled onto
 *    every existing row) means no PIN is set — the disconnect button unpairs
 *    immediately, exactly as before, so the rollout is backward-compatible
 *    (nothing changes until an OWNER sets a PIN via PATCH /v1/organizations/me).
 *
 * Only the hash is ever stored — the plaintext PIN is never persisted. Pure
 * additive (no data backfill, no index); a NULL column needs no in-place rewrite.
 */
export class AddOrgDisconnectPin1721400000000 implements MigrationInterface {
  name = 'AddOrgDisconnectPin1721400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "disconnect_pin_hash" varchar(128)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "disconnect_pin_hash"`,
    );
  }
}
