import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import {
  ScreenDeviceKind,
  ScreenOrientation,
  ScreenStatus,
} from '@vewport/shared-types';
import type { ScreenCapabilities, ScreenMetadata } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * TypeORM entity for the `screens` table.
 *
 * The `current_group_id` FK to `screen_groups` (migration
 * 1714000000000-ScreensAndPairing, ON DELETE SET NULL) enforces referential
 * integrity only — it carries NO organization component, so tenant isolation
 * on the group is NOT a database guarantee. Org-scoping is enforced in the
 * service layer by `ScreensService.assertGroupInOrg`, which 404s a cross-org
 * group id on create / update / assignGroup. The JS-side @ManyToOne relation
 * to ScreenGroup is intentionally omitted here: the ScreenGroup entity is
 * owned by the screen-groups module and wiring a relation to it would create a
 * circular-module import. Services that need the full group record load it via
 * ScreenGroupsService.
 */
@Entity('screens')
@Index('IDX_screens_org_created_at', ['organizationId', 'createdAt'])
@Index('IDX_screens_org_status', ['organizationId', 'status'])
@Index('IDX_screens_org_site', ['organizationId', 'siteId'])
@Index('IDX_screens_current_group_id', ['currentGroupId'])
@Index('IDX_screens_current_playlist_id', ['currentPlaylistId'])
// Serves the two org-agnostic periodic sweeps (PERFORMANCE_PLAN Phase 3.5):
// the 60s schedule-ticker enumeration (WHERE status IN ('online','pairing'))
// and the 30s offline-grace flip (WHERE status = 'online' AND last_seen_at <
// cutoff). Status leads because both sweeps filter on it without an orgId.
@Index('IDX_screens_status_last_seen', ['status', 'lastSeenAt'])
export class Screen {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /**
   * The site (location) this screen belongs to. Backfilled to the org's default
   * site by migration 1722400000000; always set on new screens. NOT NULL at the
   * DB level (see migration); typed non-null here.
   */
  @Column({ name: 'site_id', type: 'uuid' })
  siteId!: string;

  @Column({ length: 120 })
  name!: string;

  @Column({ length: 64, unique: true })
  slug!: string;

  @Column({
    type: 'enum',
    enum: ScreenOrientation,
    default: ScreenOrientation.LANDSCAPE,
  })
  orientation!: ScreenOrientation;

  @Column({ name: 'resolution_w', type: 'int', default: 1920 })
  resolutionW!: number;

  @Column({ name: 'resolution_h', type: 'int', default: 1080 })
  resolutionH!: number;

  /**
   * Interactive-kiosk layer (migration 1722000000000). What role the screen
   * plays — a passive signage `display` (the default) or an interactive
   * `kiosk`. Additive with a non-null default, so every existing screen reads
   * as a DISPLAY and nothing changes behaviourally until an operator promotes
   * a screen to KIOSK.
   */
  @Column({
    name: 'device_kind',
    type: 'enum',
    enum: ScreenDeviceKind,
    default: ScreenDeviceKind.DISPLAY,
  })
  deviceKind!: ScreenDeviceKind;

  /**
   * Operator-declared hardware capabilities (touch / printer / paymentTerminal
   * / scanner / nfc / cashDrawer). Absent keys read as `false`; `{}` for a
   * plain display.
   */
  @Column({ name: 'capabilities', type: 'jsonb', default: () => "'{}'::jsonb" })
  capabilities!: ScreenCapabilities;

  @Column({
    type: 'enum',
    enum: ScreenStatus,
    default: ScreenStatus.PAIRING,
  })
  status!: ScreenStatus;

  /**
   * Operator on/off switch (Decision 2026-05-17). A disabled screen is
   * retained with all its history/pairing/group but treated as
   * intentionally inactive: excluded from "needs attention" and
   * visually de-emphasized in the UI. Default true so every existing
   * row is enabled after the additive migration.
   */
  @Column({ type: 'boolean', default: true })
  enabled!: boolean;

  /**
   * Operator setting "Force fullscreen (auto)" (migration 1723000000000).
   * When true the paired player auto-enters fullscreen on any user gesture
   * and re-enters whenever fullscreen is lost. Browsers require a real user
   * gesture for `requestFullscreen`, so a gestureless device is unaffected.
   * Default false so every existing row is unchanged after the additive
   * migration.
   */
  @Column({ name: 'force_fullscreen', type: 'boolean', default: false })
  forceFullscreen!: boolean;

  /**
   * Per-screen pairing lock override (migration 1723900000000, ADR 175).
   * Tri-state: `true` refuses self-service pairing (regenerate code / bind /
   * confirm) for THIS screen regardless of the org default; `false` explicitly
   * allows pairing even when the org-wide lock
   * (`organizations.disable_self_service_pairing`) is ON; NULL (the default,
   * and the value on every pre-existing row) inherits the org default. An
   * effective lock refuses EVERY dashboard role — ADR 175 removed the former
   * "restrict pairing to owners" arm, so the OWNER lifts the lock (PATCH)
   * instead of bypassing it; only a platform SUPER_ADMIN bypasses (regulatory
   * access, mirroring the ownership filter). Set OWNER-only via
   * PATCH /v1/screens/:id (`pairingLocked`).
   */
  @Column({ name: 'pairing_locked', type: 'boolean', nullable: true })
  pairingLocked!: boolean | null;

  /**
   * Per-screen disconnect-PIN override (migration 1723900000000, ADR 175).
   * When set, the on-device disconnect button must collect THIS PIN and the
   * server verify it (`POST /v1/player/verify-disconnect-pin`) before the
   * screen unpairs — the org-level PIN is ignored for this screen. NULL (the
   * default, and the value on every pre-existing row) falls back to the
   * org-level `organizations.disconnect_pin_hash`. Stores ONLY a bcrypt hash
   * (cost 12, salted + slow — same scheme as the org PIN); the plaintext PIN
   * is never persisted, logged, or returned (the API exposes only the
   * presence flag `disconnectPinSet`). Set/cleared OWNER-only via
   * PATCH /v1/screens/:id (`disconnectPin`).
   */
  @Column({
    name: 'disconnect_pin_hash',
    type: 'varchar',
    length: 128,
    nullable: true,
  })
  disconnectPinHash!: string | null;

  /**
   * Platform-moderation blackout (migration 1721100000000). Stamped by a
   * SUPER_ADMIN; resolved exactly like the operator's `enabled = false`
   * switch (the player tears playback down to solid black) but only
   * platform staff can clear it. Distinct from `enabled` so the two
   * switches can never overwrite each other. NULL ⇒ not moderated.
   */
  @Column({ name: 'moderation_disabled_at', type: 'timestamptz', nullable: true })
  moderationDisabledAt!: Date | null;

  /** Operator-facing reason recorded with the blackout. */
  @Column({ name: 'moderation_disabled_reason', type: 'text', nullable: true })
  moderationDisabledReason!: string | null;

  /**
   * Per-client ownership: see migration 1717200000000. Inside an org,
   * a screen is private to the user who claimed it (by issuing the
   * pairing code that the device consumed). SUPER_ADMIN bypasses
   * the filter for regulatory access.
   *
   * Stays NULLABLE because of the three-state model:
   *
   *   - unclaimed pool — `createdByUserId` NULL,  `tokenHash` NULL
   *     never paired (or released back to the pool); visible to every
   *     org member, any of them can issue a fresh code to claim it.
   *
   *   - claimed + unlocked — `createdByUserId` X, `tokenHash` NULL
   *     owner X removed the device but kept the claim; only X (and
   *     SUPER_ADMIN) can regenerate a pairing code to re-attach.
   *
   *   - claimed + paired — `createdByUserId` X, `tokenHash` Y
   *     normal operating state.
   *
   * The DB-level CHECK constraint
   * `CK_screens_no_token_without_owner` forbids only the fourth
   * combination (creator NULL + token NOT NULL — a token nobody
   * owns). `release()` flips a claimed screen back to the unclaimed
   * pool; `pair()` flips an unclaimed screen into "claimed + paired"
   * by stamping the issuing user from the Redis pairing payload.
   */
  @Column({ name: 'created_by_user_id', type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  @Column({ name: 'token_hash', length: 128, type: 'varchar', nullable: true })
  tokenHash!: string | null;

  /**
   * Wall-clock timestamp when the current participation token was minted.
   * NULL ⇔ no active token (unpaired screen). The /screens WS gateway
   * rejects authentications whose token is older than `MAX_TOKEN_AGE_DAYS`
   * — see migration 1715840000000-AddScreenTokenIssuedAt for the backfill
   * rationale.
   */
  @Column({ name: 'token_issued_at', type: 'timestamptz', nullable: true })
  tokenIssuedAt!: Date | null;

  @Column({ name: 'last_seen_at', type: 'timestamptz', nullable: true })
  lastSeenAt!: Date | null;

  @Column({ name: 'last_ip', length: 64, type: 'varchar', nullable: true })
  lastIp!: string | null;

  @Column({ name: 'user_agent', type: 'text', nullable: true })
  userAgent!: string | null;

  @Column({ name: 'current_group_id', type: 'uuid', nullable: true })
  currentGroupId!: string | null;

  // NOTE (P7 cutover): the legacy `owner_video_wall_id` column still exists
  // in the DB but is intentionally UNMAPPED — every screen is standalone now
  // (wall panels are wall-native `video_wall_tiles` rows). A follow-up
  // migration drops the column one release later.

  /**
   * The single content source for the screen (Phase 7): the Playlist it
   * plays. A screen that should "just show one design / livestream" is
   * backed by an auto-wrapped one-item Playlist. The legacy direct
   * `current_design_id` / `current_livestream_url` slots were dropped in
   * Phase 7 (migration 1718200000000) — all normal content resolves
   * through a Playlist (or the emergency override below / a video wall).
   */
  @Column({ name: 'current_playlist_id', type: 'uuid', nullable: true })
  currentPlaylistId!: string | null;

  /**
   * Interactive-kiosk layer (migration 1722200000000). The Kiosk App this
   * screen runs as its interactive overlay, or null for a plain signage screen.
   * When set, the player loads the app over its normal resolved content (which
   * becomes the idle/attract layer). FK to `kiosk_apps(id)` ON DELETE SET NULL —
   * deleting the app simply drops the binding. NULL ⇔ no kiosk app.
   */
  @Column({ name: 'current_kiosk_app_id', type: 'uuid', nullable: true })
  currentKioskAppId!: string | null;

  /**
   * Emergency takeover URL (Phase 4). When non-null this URL is rendered
   * full-screen and OVERRIDES everything else — video wall, schedule,
   * livestream, playlist, and design — until cleared. It deliberately
   * sits OUTSIDE the design↔playlist↔livestream mutex: it is not "content
   * the operator assigned", it is a panic lever (alerts, evacuation
   * notices, maintenance pages) that wins unconditionally at resolver
   * priority 0. Rendered via the existing `kind:'livestream'` payload
   * arm so the player needs no new branch.
   *
   * MUST keep an explicit string column type on a nullable @Column — a
   * nullable column with an inferred (Object) type bricks api boot.
   */
  @Column({ name: 'emergency_override_url', type: 'varchar', length: 2048, nullable: true })
  emergencyOverrideUrl!: string | null;

  /**
   * P2 — pointer to the active org-level Emergency Alert broadcast that has
   * taken this screen over, or null. Set by `AlertsService.broadcast` (through
   * the same `ScreensService` priority-0 primitive the single-screen
   * `emergency_override_url` uses) and cleared by the alert's auto-restore job
   * or a manual clear. Resolves AHEAD of `emergency_override_url`: when set,
   * `resolveActiveContentForScreen` loads the baked alert content
   * (`alert_broadcasts`) and returns it as a `design` (template / message) or
   * `livestream` (URL) payload — the SAME renderer inputs the live player
   * already renders, so designer↔player parity holds with no new player branch.
   *
   * FK to `alert_broadcasts(id)` is `ON DELETE SET NULL` (migration
   * 1720700000000): deleting an alert row simply drops the takeover and the
   * resolver falls back to the underlying content (the override sits OUTSIDE
   * the content mutex, so "restore" is just "clear the pointer").
   *
   * MUST keep an explicit string column type on a nullable @Column — a
   * nullable column with an inferred (Object) type bricks api boot.
   */
  @Column({ name: 'emergency_override_alert_id', type: 'uuid', nullable: true })
  emergencyOverrideAlertId!: string | null;

  /**
   * Low-resolution snapshot pipeline (Phase A). Object key under the
   * private media bucket pointing to the current low-res frame of what
   * the screen is playing. Overwrite-in-place — the storage layer never
   * keeps history. Read access is via a short-TTL signed URL minted on
   * demand. NULL ⇔ no snapshot yet.
   */
  @Column({ name: 'snapshot_key', type: 'text', nullable: true })
  snapshotKey!: string | null;

  /** Wall-clock when the last successful commit landed; drives the
   *  "Live preview · updated X ago" caption and the staleness banner. */
  @Column({ name: 'snapshot_updated_at', type: 'timestamptz', nullable: true })
  snapshotUpdatedAt!: Date | null;

  /** SHA-256 (hex) of the encoded JPEG bytes the player last uploaded.
   *  Used as the dedup gate on commit: identical hash → no-op response. */
  @Column({ name: 'snapshot_content_hash', type: 'text', nullable: true })
  snapshotContentHash!: string | null;

  /**
   * One of `available | unavailable_iframe | unavailable_cors`. The two
   * `unavailable_*` sentinels mean the player physically cannot capture
   * (cross-origin iframe / CORS-tainted HLS); the dashboard renders a
   * labelled placeholder instead of a stale image.
   */
  @Column({ name: 'snapshot_state', type: 'text', nullable: true })
  snapshotState!: 'available' | 'unavailable_iframe' | 'unavailable_cors' | null;

  /**
   * Transient (not a column): populated by the listing/finder queries via
   * a LEFT JOIN to the playlists table so consumers (web, Odoo) can render
   * the assigned playlist name without an N+1 follow-up GET. Always
   * undefined unless the loader explicitly hydrates it; the response DTO
   * coerces undefined to null.
   */
  currentPlaylistName?: string | null;

  /**
   * First-run sample content (migration 1719600000000). True ⇒ a placeholder
   * screen seeded by onboarding (status PAIRING, no token at seed time).
   * ADOPT-ON-PAIR (ADR 172): the moment a real device pairs to a sample
   * screen, every token-mint path flips `isSample` to false IN THE SAME SAVE
   * as the token — the screen is promoted to real, counts toward the paired-
   * display quota (the pair passes the same pair-time gate as a fresh pair),
   * and survives "Clear samples". While still true, sample screens are badged
   * "Sample" and EXCLUDED from the `screens` plan-limit count, storage counts,
   * and analytics ingestion, so a FREE org (cap 1) can still pair its real
   * screen while the sample sits alongside — but INCLUDED in emergency-alert
   * broadcast targeting (ADR 171). Bulk-removable via "Clear samples".
   * Legacy sample-with-token rows from before ADR 172 may still exist; no
   * backfill flips them.
   */
  @Column({ name: 'is_sample', type: 'boolean', default: false })
  isSample!: boolean;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  metadata!: ScreenMetadata;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
