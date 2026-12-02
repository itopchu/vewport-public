import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-screen pairing-security overrides (ADR 175).
 *
 * Adds two additive, nullable columns to `screens` — NULL means "inherit the
 * org-level default", so every pre-existing row behaves byte-for-byte as
 * before:
 *
 *  - `pairing_locked` (boolean, NULL). Tri-state override of the org-wide
 *    pairing lock (`organizations.disable_self_service_pairing`): `true`
 *    refuses self-service pairing (regenerate code / bind / confirm) for THIS
 *    screen regardless of the org default; `false` explicitly allows pairing
 *    even when the org-wide lock is ON; NULL inherits the org default.
 *
 *  - `disconnect_pin_hash` (varchar(128), NULL). Per-screen override of the
 *    org disconnect PIN (`organizations.disconnect_pin_hash`). Stores ONLY a
 *    bcrypt hash (cost 12 — same scheme as the org PIN; NOT sha256); the
 *    plaintext PIN is never persisted. When set, the on-device disconnect
 *    button must collect THIS PIN; NULL falls back to the org-level PIN.
 *
 * ADR 175 also removed the "restrict pairing to owners" arm of the org
 * kill-switch: an effective lock now refuses every dashboard role (platform
 * SUPER_ADMIN excepted) — that change is code-only, no schema impact.
 *
 * Pure additive + reversible. No index — both columns are only read on rows
 * already fetched by primary key / pairing lookups, never queried by.
 */
export class AddScreenPairingSecurityOverrides1723900000000
  implements MigrationInterface
{
  name = 'AddScreenPairingSecurityOverrides1723900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "pairing_locked" boolean`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" ADD COLUMN IF NOT EXISTS "disconnect_pin_hash" character varying(128)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "disconnect_pin_hash"`,
    );
    await queryRunner.query(
      `ALTER TABLE "screens" DROP COLUMN IF EXISTS "pairing_locked"`,
    );
  }
}
