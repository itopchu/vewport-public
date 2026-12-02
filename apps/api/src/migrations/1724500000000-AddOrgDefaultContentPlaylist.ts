import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Org-level schedule-gap default content (ADR 181 follow-up — the deferred
 * "schedule-gap default-content fallback").
 *
 * `organizations.default_content_playlist_id` (uuid, NULL): the playlist a
 * screen falls back to when it would otherwise show NOTHING — i.e. it has no
 * winning schedule AND no assigned `current_playlist_id` (the resolver's
 * terminal "nothing assigned" state). It fills ONLY that true gap: an active
 * schedule (including a SLEEP window), an assigned+resolvable currentPlaylistId,
 * an emergency override, and a disabled/moderated/suspended blackout all win
 * above it and are evaluated first in `ScreensService.resolveScreenContentCore`.
 *
 * FK → `playlists(id)` ON DELETE SET NULL — deleting the chosen playlist simply
 * clears the pointer (gap screens fall back to blank on the next resolve tick),
 * mirroring `screens.current_playlist_id` / `screens.current_group_id` /
 * `screens.emergency_override_alert_id`.
 *
 * Pure additive + reversible: every existing org row starts NULL (no default →
 * byte-for-byte the prior blank-on-gap behaviour). Tenant isolation is enforced
 * in code (the FK carries no org component, so `OrganizationsService.updateMe`
 * org-scopes the playlist existence check before writing — Rule 6).
 */
export class AddOrgDefaultContentPlaylist1724500000000
  implements MigrationInterface
{
  name = 'AddOrgDefaultContentPlaylist1724500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "default_content_playlist_id" uuid`,
    );

    await queryRunner.query(
      `ALTER TABLE "organizations"
         ADD CONSTRAINT "FK_organizations_default_content_playlist"
         FOREIGN KEY ("default_content_playlist_id")
         REFERENCES "playlists" ("id") ON DELETE SET NULL`,
    );

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_organizations_default_content_playlist_id" ON "organizations" ("default_content_playlist_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_organizations_default_content_playlist_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP CONSTRAINT IF EXISTS "FK_organizations_default_content_playlist"`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN IF EXISTS "default_content_playlist_id"`,
    );
  }
}
