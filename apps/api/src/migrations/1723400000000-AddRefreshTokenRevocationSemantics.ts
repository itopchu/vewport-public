import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Teaches `refresh_tokens` to distinguish a CONSUMED token from a DELIBERATELY
 * REVOKED one, and to remember when its session began.
 *
 * `revoked_reason` — before this column, `revoked_at IS NOT NULL` meant both
 * "rotated away by a successful refresh" and "the user signed this device
 * out". The refresh path treated every revoked row as reuse evidence, so an
 * ejected device's next silent refresh tripped `revokeAllForUser` and signed
 * the user out of the session they were sitting in. Only a rotation-consumed
 * row is theft evidence; see `RefreshTokenRevocationReason`.
 *
 * `chain_started_at` — the session's sign-in instant, carried across
 * rotations. Without it, recovering the sign-in time meant loading every
 * refresh row a user has ever held (including revoked and expired ones) and
 * walking `replaced_by_id` backwards, which made `GET /auth/sessions` an
 * unbounded read.
 *
 * BACKFILL is exact, not a guess: `replaced_by_id` is written if and only if a
 * rotation produced a successor, so it is a reliable witness of which revoked
 * rows were rotations. Rows with a successor become 'rotated' (reuse detection
 * stays armed on exactly the rows it was armed on before); revoked rows
 * without one were sign-outs or sweeps and become 'revoked-all', the generic
 * explicit-revocation bucket — they cannot be attributed more finely after the
 * fact, and every non-'rotated' value behaves identically at runtime.
 *
 * Live (unrevoked) rows keep NULL, which is what NULL means going forward.
 *
 * `chain_started_at` is backfilled by a recursive walk of the rotation chains
 * so sessions that are mid-flight when this runs keep their true sign-in time
 * instead of appearing to have started at their most recent rotation. Rows
 * that are their own origin stay NULL and fall back to `created_at`.
 *
 * Both columns are nullable and additive — no existing column is altered, and
 * an older API instance running against the migrated schema simply leaves them
 * NULL, which every reader already handles.
 */
export class AddRefreshTokenRevocationSemantics1723400000000
  implements MigrationInterface
{
  name = 'AddRefreshTokenRevocationSemantics1723400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" ADD COLUMN "revoked_reason" character varying(32)`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" ADD COLUMN "chain_started_at" TIMESTAMP WITH TIME ZONE`,
    );

    // SCALE NOTE. Both backfills below run inside the single transaction TypeORM
    // wraps every migration in, so row locks are held until the migration COMMITs
    // regardless of how the work is chunked — batching-in-transaction would not
    // shorten the lock window, and making the migration non-transactional to get
    // committed batches would trade away all-or-nothing atomicity. The accepted
    // control is the production deploy recipe's migration dry-run on a copy of the
    // prod DB, which measures the real duration before the live apply. The write
    // set is nonetheless bounded where it can be (see the chain backfill).
    //
    // Every revoked row needs its reason (reuse detection reads it if the token
    // is ever replayed — even an expired one still enters the reuse branch), so
    // this one genuinely touches all revoked rows.
    await queryRunner.query(`
      UPDATE "refresh_tokens"
      SET "revoked_reason" = CASE
        WHEN "replaced_by_id" IS NOT NULL THEN 'rotated'
        ELSE 'revoked-all'
      END
      WHERE "revoked_at" IS NOT NULL
    `);

    // Walk each rotation chain from its ORIGIN (a row nothing points at) forward
    // through `replaced_by_id`, stamping the origin's `created_at` onto every
    // descendant. UNION (not UNION ALL) plus the join guard keeps a corrupted
    // chain from looping forever.
    //
    // The UPDATE is BOUNDED to rows that are still active + unexpired — the exact
    // set `listSessions` reads (`revoked_at IS NULL AND expires_at > now()`).
    // `chain_started_at` on a revoked or expired row is never read (that path
    // falls back to `created_at`), so writing it there would only lengthen the
    // migration's write/lock footprint for no observable effect. Future rotations
    // copy the value forward from the surviving active row, so once an active
    // chain is stamped its successors inherit it. Rows left NULL fall back to
    // their own `created_at`, unchanged.
    await queryRunner.query(`
      WITH RECURSIVE chain AS (
        SELECT
          origin."id"          AS "row_id",
          origin."created_at"  AS "started_at",
          origin."replaced_by_id" AS "next_id"
        FROM "refresh_tokens" origin
        WHERE NOT EXISTS (
          SELECT 1 FROM "refresh_tokens" parent
          WHERE parent."replaced_by_id" = origin."id"
        )
        UNION
        SELECT
          child."id",
          chain."started_at",
          child."replaced_by_id"
        FROM "refresh_tokens" child
        JOIN chain ON chain."next_id" = child."id"
      )
      UPDATE "refresh_tokens" rt
      SET "chain_started_at" = chain."started_at"
      FROM chain
      WHERE chain."row_id" = rt."id"
        AND chain."started_at" < rt."created_at"
        AND rt."revoked_at" IS NULL
        AND rt."expires_at" > now()
    `);

    // Every read of the session list is "this user's live rows"; the partial
    // index serves it directly and stays small because revoked rows drop out.
    await queryRunner.query(`
      CREATE INDEX "IDX_refresh_tokens_user_active"
      ON "refresh_tokens" ("user_id", "expires_at")
      WHERE "revoked_at" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_refresh_tokens_user_active"`);
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" DROP COLUMN "chain_started_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "refresh_tokens" DROP COLUMN "revoked_reason"`,
    );
  }
}
