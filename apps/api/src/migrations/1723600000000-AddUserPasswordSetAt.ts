import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `users.password_set_at` — "does a human know a password for this row?"
 *
 * Part of the P0 account-pre-emption fix (2026-07-19). The invite API returned
 * the raw invitation token in its own HTTP response, so any registrant could
 * mint a real `users` row for an email they do not own and then credential it
 * via `/auth/accept-invite`. Two of the three fixes need to tell an INVITE STUB
 * (placeholder hash nobody knows) apart from an ESTABLISHED ACCOUNT (a password
 * a human picked), and nothing in the schema expressed that difference —
 * `password_hash` is NOT NULL on both, so both look identical.
 *
 * NULL  ⇒ only a machine-generated placeholder hash has ever been stored.
 * SET   ⇒ a human chose this password; someone can sign in as this account.
 *
 * BACKFILL — deliberately asymmetric, and the asymmetry is the point:
 *  - Federated accounts still gated on `must_set_password` hold a random hash
 *    the user never learns, so they stay NULL.
 *  - Never-logged-in rows carrying a PENDING invitation are invite stubs and
 *    stay NULL, so invitations already in flight when this deploys can still
 *    be accepted. Without this clause every outstanding invite would break.
 *    BUT a row is only spared as a stub when it ALSO owns no active org.
 *    `register()` creates the user's own org with an active OWNER membership
 *    and does NOT stamp `last_login_at` (only `login()` does), so a genuine
 *    self-registered owner who has not logged in yet AND happens to have been
 *    invited to a second org would otherwise match the stub shape and be left
 *    NULL — i.e. re-credentialable via `acceptInvite`. An active `owner`
 *    membership proves a human account (invited roles exclude OWNER; ownership
 *    only transfers to an already-active member), so any owner is stamped.
 *    A pure invite stub owns no org and still stays NULL, as intended.
 *  - Everything else is stamped with `created_at`. That instant is a lower
 *    bound, not the true set-time, and it is only ever compared against NULL —
 *    the value itself is never surfaced or used for ordering.
 *
 * Mis-classifying a stub as credentialed is the SAFE direction: the account
 * loses a silent-adopt shortcut and recovers through password reset. The
 * reverse would hand out the very overwrite this change exists to stop.
 *
 * KNOWN LIMIT (operator action, not fixable in SQL): rows already pre-empted
 * through the old invite path are indistinguishable from legitimate accounts
 * here, because the old `acceptInvite` stamped `email_verified = true` on them.
 * This migration does NOT lock out or mutate live accounts on a guess. Audit
 * candidates with:
 *   SELECT u.id, u.email, i.invited_by_user_id, i.accepted_at
 *   FROM users u JOIN invitations i ON i.user_id = u.id
 *   WHERE i.status = 'accepted' AND u.last_login_at IS NULL;
 * — an accepted invitation on an account that has never logged in normally is
 * the shape pre-emption leaves behind.
 */
export class AddUserPasswordSetAt1723600000000 implements MigrationInterface {
  name = 'AddUserPasswordSetAt1723600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
      ADD COLUMN IF NOT EXISTS "password_set_at" TIMESTAMP WITH TIME ZONE
    `);

    await queryRunner.query(`
      UPDATE "users" u
      SET "password_set_at" = u."created_at"
      WHERE u."must_set_password" = false
        AND NOT (
          u."last_login_at" IS NULL
          AND EXISTS (
            SELECT 1 FROM "invitations" i
            WHERE i."user_id" = u."id" AND i."status" = 'pending'
          )
          AND NOT EXISTS (
            SELECT 1 FROM "memberships" m
            WHERE m."user_id" = u."id"
              AND m."role" = 'owner'
              AND m."is_active" = true
          )
        )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users" DROP COLUMN IF EXISTS "password_set_at"
    `);
  }
}
