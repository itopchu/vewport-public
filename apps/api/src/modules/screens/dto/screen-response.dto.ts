import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ScreenDeviceKind,
  ScreenOrientation,
  ScreenStatus,
} from '@vewport/shared-types';
import type { ScreenCapabilities, ScreenMetadata } from '@vewport/shared-types';
import { Screen } from '../entities/screen.entity';

export class ScreenResponseDto {
  @ApiProperty({ description: 'Screen id (UUID)', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning organization id (UUID)', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({
    description:
      'Site (location) id this screen belongs to (UUID). Every screen belongs to exactly one site; legacy screens were backfilled to their org\'s default site.',
    format: 'uuid',
  })
  siteId!: string;

  @ApiProperty({ description: 'Display name' })
  name!: string;

  @ApiProperty({
    description: 'Human-readable URL slug used in the player kiosk URL',
    example: 'lobby-1-a7k3',
  })
  slug!: string;

  @ApiProperty({ description: 'Orientation', enum: ScreenOrientation })
  orientation!: ScreenOrientation;

  @ApiProperty({ description: 'Canvas width in pixels' })
  resolutionW!: number;

  @ApiProperty({ description: 'Canvas height in pixels' })
  resolutionH!: number;

  @ApiProperty({
    description:
      'Screen role: a passive signage `display` (default) or an interactive `kiosk` (touch-driven, runs a Kiosk App / ordering flow). Every screen created before the kiosk layer reads as `display`.',
    enum: ScreenDeviceKind,
  })
  deviceKind!: ScreenDeviceKind;

  @ApiProperty({
    description:
      'Operator-declared hardware capabilities (touch / printer / paymentTerminal / scanner / nfc / cashDrawer). Absent keys read as false; {} for a plain display.',
    type: 'object',
    additionalProperties: { type: 'boolean' },
  })
  capabilities!: ScreenCapabilities;

  @ApiProperty({ description: 'Current status', enum: ScreenStatus })
  status!: ScreenStatus;

  @ApiProperty({
    description:
      'Operator on/off switch. false = intentionally inactive (kept but excluded from "needs attention" and de-emphasized).',
  })
  enabled!: boolean;

  @ApiProperty({
    description:
      'Force fullscreen (auto): when true the paired player auto-enters fullscreen on the next user gesture and re-enters whenever fullscreen is lost.',
  })
  forceFullscreen!: boolean;

  @ApiProperty({
    description:
      'Per-screen pairing lock override (ADR 175). true = pairing refused for this screen regardless of the org default; false = explicitly allowed even when the org-wide lock is on; null = inherits the org default (disableSelfServicePairing). OWNER-only to change.',
    nullable: true,
  })
  pairingLocked!: boolean | null;

  @ApiProperty({
    description:
      'True when a per-screen disconnect-PIN override is set (the on-device disconnect button then requires THAT PIN, ignoring the org PIN). Presence flag only — the PIN and its bcrypt hash are never exposed. False = no override: the org-level PIN (if any) applies.',
  })
  disconnectPinSet!: boolean;

  @ApiProperty({
    description:
      'True when this is a placeholder screen seeded by first-run onboarding. Badged "Sample", excluded from the screens plan-limit count, removable via "Clear samples".',
  })
  isSample!: boolean;

  @ApiPropertyOptional({
    description:
      'Platform-moderation blackout stamp (ISO 8601), or null. While set the screen renders nothing (same blackout as enabled=false) and only platform staff can clear it. The dashboard shows "Disabled by Vewport".',
    nullable: true,
  })
  moderationDisabledAt!: string | null;

  @ApiPropertyOptional({
    description: 'Moderation reason shown to the owning operator, or null.',
    nullable: true,
  })
  moderationDisabledReason!: string | null;

  @ApiProperty({
    description:
      'True when this screen is currently bound to a device (a token has been issued and not yet revoked). While locked, regenerating a pairing code is refused — the operator must unlock first.',
  })
  locked!: boolean;

  @ApiPropertyOptional({
    description: 'Last heartbeat timestamp (ISO 8601) or null',
    nullable: true,
  })
  lastSeenAt!: string | null;

  @ApiPropertyOptional({ description: 'Last seen IP, or null', nullable: true })
  lastIp!: string | null;

  @ApiPropertyOptional({ description: 'Last reported user agent, or null', nullable: true })
  userAgent!: string | null;

  @ApiPropertyOptional({
    description: 'Current screen-group UUID, or null if unassigned',
    nullable: true,
    format: 'uuid',
  })
  currentGroupId!: string | null;

  @ApiPropertyOptional({
    description:
      'The single content source for the screen: the playlist UUID it plays, or null. A screen that "just shows one design / livestream" is backed by an auto-wrapped one-item playlist (Phase 7).',
    nullable: true,
    format: 'uuid',
  })
  currentPlaylistId!: string | null;

  @ApiPropertyOptional({
    description:
      'Name of the currently assigned playlist (denormalized so the screens listing avoids an N+1 lookup), or null when no playlist is assigned or the FK is orphaned.',
    nullable: true,
  })
  currentPlaylistName!: string | null;

  @ApiPropertyOptional({
    description:
      'The interactive Kiosk App this screen runs as its overlay (interactive-kiosk layer), or null for plain signage.',
    nullable: true,
    format: 'uuid',
  })
  currentKioskAppId!: string | null;

  @ApiPropertyOptional({
    description:
      'Emergency takeover URL, or null. When set, this URL is shown full-screen and OVERRIDES every other content source (layout/schedule/livestream/playlist/design) until cleared — a panic lever, outside the design/playlist/livestream mutex.',
    nullable: true,
    format: 'uri',
    maxLength: 2048,
  })
  emergencyOverrideUrl!: string | null;

  @ApiProperty({
    description: 'Device metadata blob (deviceModel, osVersion, appVersion, etc)',
    type: 'object',
    additionalProperties: true,
  })
  metadata!: ScreenMetadata;

  @ApiPropertyOptional({
    description:
      'Low-resolution snapshot of what the screen is currently playing. Populated by the snapshot pipeline (Phase A+). `state` is one of `none` (no snapshot ever committed), `available` (fresh), `stale` (older than 5 min), `unavailable_iframe` / `unavailable_cors` (player physically can\'t capture).',
    type: 'object',
    additionalProperties: false,
    nullable: true,
  })
  snapshot!: {
    signedUrl: string | null;
    updatedAt: string | null;
    state: 'available' | 'stale' | 'unavailable_iframe' | 'unavailable_cors' | 'none';
  };

  @ApiProperty({ description: 'Created at (ISO 8601)' })
  createdAt!: string;

  @ApiProperty({ description: 'Updated at (ISO 8601)' })
  updatedAt!: string;

  static from(entity: Screen): ScreenResponseDto {
    const dto = new ScreenResponseDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.siteId = entity.siteId;
    dto.name = entity.name;
    dto.slug = entity.slug;
    dto.orientation = entity.orientation;
    dto.resolutionW = entity.resolutionW;
    dto.resolutionH = entity.resolutionH;
    dto.deviceKind = entity.deviceKind ?? ScreenDeviceKind.DISPLAY;
    dto.capabilities = entity.capabilities ?? {};
    dto.status = entity.status;
    dto.enabled = entity.enabled;
    dto.forceFullscreen = entity.forceFullscreen ?? false;
    // Tri-state override surfaces as-is (null = inherit); only the PRESENCE of
    // a screen-level PIN is ever exposed — never the hash (ADR 175).
    dto.pairingLocked = entity.pairingLocked ?? null;
    dto.disconnectPinSet = Boolean(entity.disconnectPinHash);
    dto.isSample = entity.isSample;
    dto.moderationDisabledAt = entity.moderationDisabledAt
      ? entity.moderationDisabledAt.toISOString()
      : null;
    dto.moderationDisabledReason = entity.moderationDisabledReason;
    dto.locked = entity.tokenHash !== null;
    dto.lastSeenAt = entity.lastSeenAt ? entity.lastSeenAt.toISOString() : null;
    dto.lastIp = entity.lastIp;
    dto.userAgent = entity.userAgent;
    dto.currentGroupId = entity.currentGroupId;
    dto.currentPlaylistId = entity.currentPlaylistId;
    dto.currentPlaylistName = entity.currentPlaylistName ?? null;
    dto.currentKioskAppId = entity.currentKioskAppId ?? null;
    dto.emergencyOverrideUrl = entity.emergencyOverrideUrl ?? null;
    dto.metadata = entity.metadata ?? {};
    // The signed URL + derived `state` are filled by ScreensService for
    // single-screen reads (it has access to the snapshot service +
    // signer). Bare from() returns the placeholder so the response shape
    // is stable for non-detail call sites (list paths, etc.).
    dto.snapshot = { signedUrl: null, updatedAt: null, state: 'none' };
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}
