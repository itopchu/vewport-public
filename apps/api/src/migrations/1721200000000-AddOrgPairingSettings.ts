import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Pairing kill-switch (pairing-redesign P2.3).
 *
 * Adds one additive, NOT-NULL-with-default column to `organizations`:
 *
 *  - `disable_self_service_pairing` boolean DEFAULT false — when true, the org
 *    restricts self-service screen pairing (generate code / bind / confirm) to
 *    the OWNER (platform SUPER_ADMIN always bypasses); ADMIN/EDITOR are refused
 *    with 403. Default false means every existing row reads as "self-service
 *    pairing allowed" — the rollout changes nothing until an OWNER flips it via
 *    PATCH /v1/organizations/me, so behaviour is backward-compatible.
 *
 * Pure additive (no data backfill, no index) — the default backfills every
 * existing row to `false` in place.
 */
export class AddOrgPairingSettings1721200000000 implements MigrationInterface {
  name = 'AddOrgPairingSettings1721200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "disable_self_service_pairing" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "disable_self_service_pairing"`,
    );
  }
}
