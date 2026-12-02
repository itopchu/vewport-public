import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Widen `schedules.content_id` from `uuid` to `varchar(2048)`.
 *
 * The column has ALWAYS been meant to hold whatever the `CreateScheduleDto`
 * contract permits for `contentId` — a 1..2048 character string (see
 * `create-schedule.dto.ts`, which validates it with `@IsString @Length(1,2048)`
 * and deliberately NOT `@IsUUID`). For a PLAYLIST schedule that string is a
 * playlist UUID; for a LIVESTREAM schedule it is the stream URL, which the
 * resolver reads back verbatim as the livestream payload `url`
 * (`screens.service.ts` livestream arm). But the physical column was declared
 * `uuid` at table creation (1714500000000) and never widened, so persisting a
 * livestream URL raises Postgres `invalid input syntax for type uuid` — which
 * surfaces to the client as a 500 DATABASE_ERROR instead of a save.
 *
 * Precedent for the miss: 1718700000000 widened the `content_type` CHECK to
 * allow 'livestream'/'sleep' but left THIS column's type untouched — the same
 * failure class, only half-fixed. This migration completes it.
 *
 * The `uuid -> text` cast is LOSSLESS: a uuid renders as its canonical 36-char
 * string, which fits `varchar(2048)`. NOT NULL is preserved (ALTER COLUMN TYPE
 * does not touch nullability). Postgres rebuilds the dependent
 * `IDX_schedules_content` btree (content_type, content_id) automatically as
 * part of the type change, so the index definition is unaffected.
 */
export class WidenScheduleContentIdToVarchar1724100000000
  implements MigrationInterface
{
  name = 'WidenScheduleContentIdToVarchar1724100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "schedules"
         ALTER COLUMN "content_id" TYPE varchar(2048)
         USING "content_id"::text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // varchar -> uuid is LOSSY: every LIVESTREAM row carries a stream URL in
    // content_id, and a URL cannot cast back to uuid. Rather than let Postgres
    // abort the migration mid-cast (or, worse, silently corrupt data), GUARD
    // the downgrade: if any value is not a canonical UUID, refuse with a clear,
    // actionable error so the operator repoints/deletes those rows first. Only
    // when every value is already a UUID is the reverse cast safe.
    const offendersRaw: unknown = await queryRunner.query(
      `SELECT COUNT(*)::text AS count
         FROM "schedules"
        WHERE "content_id" !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`,
    );
    const offenders = offendersRaw as Array<{ count: string }>;
    const bad = Number(offenders[0]?.count ?? '0');
    if (bad > 0) {
      throw new Error(
        `Cannot revert WidenScheduleContentIdToVarchar1724100000000: ` +
          `${bad} schedules.content_id value(s) are not valid UUIDs (e.g. ` +
          `LIVESTREAM stream URLs) and would be lost casting varchar -> uuid. ` +
          `Repoint or delete those schedules before reverting this migration.`,
      );
    }
    await queryRunner.query(
      `ALTER TABLE "schedules"
         ALTER COLUMN "content_id" TYPE uuid
         USING "content_id"::uuid`,
    );
  }
}
