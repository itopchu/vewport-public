import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type {
  DesignData,
  PlacementFitMode,
  PlacementTransform,
  ResolvedAudioTrack,
  ResolvedComposition,
  ResolvedPlacement,
  ResolvedPlacementContent,
  PlaylistItemAdvance,
  ResolvedPlaylist,
  ResolvedPlaylistItem,
  TransitionConfig,
  ScreenContentPayload,
} from '@vewport/shared-types';

export class ScreenResponseForPlayerDto {
  @ApiProperty({ description: 'Screen UUID' })
  id!: string;

  @ApiProperty({
    description:
      'Globally-unique screen slug. The player stores this and echoes it back ' +
      'in the X-Screen-Slug header / socket auth so the server can bind the ' +
      'token to exactly this screen URL (pairing-licensing fix).',
  })
  slug!: string;

  @ApiProperty({ description: 'Display name' })
  name!: string;

  @ApiProperty({ enum: ScreenOrientation, description: 'Orientation' })
  orientation!: ScreenOrientation;

  @ApiProperty({ description: 'Canvas width in pixels' })
  resolutionW!: number;

  @ApiProperty({ description: 'Canvas height in pixels' })
  resolutionH!: number;

  @ApiProperty({ enum: ScreenStatus, description: 'Current status' })
  status!: ScreenStatus;

  @ApiPropertyOptional({
    description:
      "Video-wall full fork Phase 3 discriminant. Set to 'tile' ONLY for a " +
      'wall-native video-wall tile so the player routes its config/heartbeat to ' +
      'the tile endpoints; OMITTED for a normal screen (a missing value means a ' +
      "screen), so a screen's payload — and its config ETag — is unchanged.",
    enum: ['tile'],
  })
  deviceKind?: 'tile';

  @ApiPropertyOptional({
    description:
      'Present and true ONLY when the operator enabled "Force fullscreen ' +
      '(auto)" for this screen — the player then auto-enters fullscreen on the ' +
      'next user gesture and re-enters whenever fullscreen is lost. OMITTED ' +
      'when false so existing screen payloads — and their config ETags — stay ' +
      'byte-identical.',
    enum: [true],
  })
  forceFullscreen?: true;
}

export class OrganizationBrandingDto {
  @ApiPropertyOptional({ description: 'Organization logo URL' })
  logoUrl?: string;

  @ApiPropertyOptional({ description: 'Primary brand colour (hex or css)' })
  primaryColor?: string;

  @ApiPropertyOptional({ description: 'Secondary brand colour (hex or css)' })
  secondaryColor?: string;
}

export class OrganizationForPlayerDto {
  @ApiProperty({ description: 'Organization UUID' })
  id!: string;

  @ApiProperty({ description: 'Organization name' })
  name!: string;

  @ApiProperty({
    type: OrganizationBrandingDto,
    nullable: true,
    description: 'Branding assets for the player chrome',
  })
  branding!: OrganizationBrandingDto | null;
}

export class ActiveDesignDto {
  @ApiProperty({ description: 'Design UUID' })
  id!: string;

  @ApiProperty({ description: 'Design display name' })
  name!: string;

  @ApiProperty({
    type: Object,
    description: 'Serialised Fabric canvas snapshot ready for the renderer',
  })
  canvasData!: DesignData;
}

// ────────────────────────────────────────────────────────────
// Resolved composition / playlist DTOs (Phase 4)
// ────────────────────────────────────────────────────────────
//
// A playlist item's content unit is now a Composition (Phase 3 moved
// `PlaylistItem.designId` → `compositionId`). The player resolves each
// item to a ResolvedComposition (placements embedded) — a legacy single
// design is wrapped server-side in a one-placement composition so the
// player sees one uniform shape. The `activeDesign` slot below stays
// design-based (screen-level `currentDesignId`) and is unchanged.

export class PlacementTransformDto implements PlacementTransform {
  @ApiProperty({ description: 'X offset on the composition canvas, in canvas pixels' })
  x!: number;

  @ApiProperty({ description: 'Y offset on the composition canvas, in canvas pixels' })
  y!: number;

  @ApiProperty({ description: 'Placement width, in canvas pixels' })
  w!: number;

  @ApiProperty({ description: 'Placement height, in canvas pixels' })
  h!: number;

  @ApiPropertyOptional({ description: 'Rotation in degrees clockwise about the rect centre' })
  rotation?: number;

  @ApiProperty({ description: 'Explicit stacking order; higher draws on top' })
  zIndex!: number;
}

export class ResolvedPlacementDto implements ResolvedPlacement {
  @ApiProperty({ description: 'Stable placement id (client-generated)' })
  id!: string;

  @ApiPropertyOptional({ description: 'Optional human-readable placement label' })
  name?: string;

  @ApiProperty({ type: PlacementTransformDto, description: 'Position + size on the canvas' })
  transform!: PlacementTransformDto;

  @ApiProperty({
    description: 'How the content is fitted into its transform rectangle',
    enum: ['cover', 'contain', 'stretch', 'tile'],
  })
  fitMode!: PlacementFitMode;

  @ApiPropertyOptional({ description: 'Opacity 0..1; defaults to 1 when absent' })
  opacity?: number;

  @ApiProperty({
    description:
      'Resolved content, discriminated by `kind` (design | media | widget | livestream). ' +
      'design embeds the current canvas (or null if missing); media embeds a signed url + type ' +
      '(or null if missing); widget/livestream pass through their config/url.',
    type: 'object',
    additionalProperties: true,
  })
  content!: ResolvedPlacementContent;
}

export class ResolvedCompositionDto implements ResolvedComposition {
  @ApiProperty({ description: 'Composition UUID (or the design id for a legacy-wrapped item)' })
  id!: string;

  @ApiProperty({ description: 'Composition display name' })
  name!: string;

  @ApiProperty({ description: 'Composition canvas width in pixels' })
  canvasW!: number;

  @ApiProperty({ description: 'Composition canvas height in pixels' })
  canvasH!: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Canvas background colour (css string) or null',
  })
  backgroundColor!: string | null;

  @ApiProperty({
    type: [ResolvedPlacementDto],
    description: 'Every placement with its referenced content resolved, in stored order',
  })
  placements!: ResolvedPlacementDto[];

  @ApiProperty({
    type: 'object',
    nullable: true,
    additionalProperties: true,
    description:
      'Resolved background audio track (signed url + volume + loop), or null when the composition has none.',
  })
  audioTrack!: ResolvedAudioTrack | null;
}

export class TransitionConfigDto implements TransitionConfig {
  @ApiProperty({ description: 'Transition type (falls back to FADE on the player if unsupported)' })
  type!: TransitionConfig['type'];

  @ApiProperty({ description: 'Transition duration in milliseconds' })
  durationMs!: number;
}

export class ResolvedPlaylistItemDto implements ResolvedPlaylistItem {
  @ApiProperty({ description: 'Playlist item UUID' })
  id!: string;

  @ApiProperty({
    description:
      'The composition this item plays (a legacy single-design item carries the design id here).',
  })
  compositionId!: string;

  @ApiProperty({ type: ResolvedCompositionDto, description: 'The resolved composition the player renders' })
  composition!: ResolvedCompositionDto;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Seconds to hold this item, or null for an unbounded item (hold until the program changes). ' +
      'A null/≤0 duration schedules no auto-advance.',
  })
  durationSeconds!: number | null;

  @ApiProperty({ type: TransitionConfigDto, description: 'Resolved transition (override ?? playlist default)' })
  transition!: TransitionConfigDto;

  @ApiProperty({
    type: 'object',
    nullable: true,
    additionalProperties: true,
    description:
      'Advance policy ({ mode, durationSeconds?, replays?, maxSeconds? }), or null for legacy ' +
      'duration-only behaviour. The player reads this to decide which timer/counter to arm; ' +
      'durationSeconds above is always also populated as the safety-net.',
  })
  advance!: PlaylistItemAdvance | null;
}

export class ResolvedPlaylistDto implements ResolvedPlaylist {
  @ApiProperty({ description: 'Playlist UUID' })
  id!: string;

  @ApiProperty({ description: 'Playlist display name' })
  name!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Playlist defaults (per-item duration + transition) applied when an item omits an override',
  })
  defaults!: ResolvedPlaylist['defaults'];

  @ApiProperty({ type: [ResolvedPlaylistItemDto], description: 'Resolved items in play order' })
  items!: ResolvedPlaylistItemDto[];
}

export class PlayerConfigDto {
  @ApiPropertyOptional({ type: Object, description: 'Full winning payload for baked alerts, sleep or livestream sound that legacy slots cannot represent.' })
  lastContent?: ScreenContentPayload;
  @ApiProperty({ type: ScreenResponseForPlayerDto })
  screen!: ScreenResponseForPlayerDto;

  @ApiProperty({ type: OrganizationForPlayerDto })
  organization!: OrganizationForPlayerDto;

  @ApiProperty({ description: 'Seconds between heartbeats', example: 30 })
  heartbeatIntervalSeconds!: number;

  @ApiProperty({ description: 'Socket.io namespace for the player', example: '/screens' })
  wsNamespace!: string;

  @ApiProperty({
    type: ActiveDesignDto,
    nullable: true,
    description:
      'Currently assigned design snapshot (full canvasData) or null if no design is assigned. ' +
      'Screen-level (currentDesignId) — stays design-based; not wrapped in a composition.',
  })
  activeDesign!: ActiveDesignDto | null;

  @ApiPropertyOptional({
    type: ResolvedPlaylistDto,
    nullable: true,
    description:
      'Resolved playlist the screen is currently showing, or null. Each item embeds a resolved ' +
      'composition (Phase 4). Mutex with `activeDesign` (Decision #77).',
  })
  activePlaylist!: ResolvedPlaylist | null;

  @ApiPropertyOptional({
    description:
      'Full-screen livestream/embed URL the screen is showing, or null. Mutex with activeDesign/activePlaylist.',
    nullable: true,
  })
  activeLivestreamUrl!: string | null;

  @ApiPropertyOptional({
    description:
      'Resolved video wall this device renders (a slice of the video-wall canvas, one playlist per zone), or null. Set only for a wall-native TILE device (video_wall_tiles row); mutually exclusive with activeDesign/activePlaylist/activeLivestreamUrl.',
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  activeVideoWall!: import('@vewport/shared-types').ResolvedVideoWall | null;

  @ApiPropertyOptional({
    description:
      'Winning schedule metadata (id, name, nextBoundaryAt) when content was picked by the schedule resolver. Null when content comes from the FK fallback (Decision #80).',
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  activeSchedule!: import('@vewport/shared-types').ActiveSchedule | null;

  @ApiProperty({
    description:
      'FREE-tier branding flag. When true the player renders the holographic Vewport mark bottom-left over all content. False on every paid plan.',
    example: false,
  })
  showWatermark!: boolean;

  @ApiProperty({
    description:
      'Pairing-redesign P2.4 (per-screen override per ADR 175) — when true an EFFECTIVE disconnect PIN exists (the screen\'s own override, or the org PIN when the screen has none), so the on-device disconnect button must collect the PIN and verify it via POST /v1/player/verify-disconnect-pin before unpairing. False (default, dark by default) means the disconnect button unpairs immediately. Presence flag only; never carries the PIN or its hash.',
    example: false,
  })
  disconnectPinRequired!: boolean;

  @ApiPropertyOptional({
    description:
      "Non-null when playback is locked but content is preserved (a FREE org's 1-month period lapsed). The player shows a branded holding screen and stops advancing content; clears the moment the org upgrades.",
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  playbackLock!: import('@vewport/shared-types').PlayerPlaybackLock | null;

  @ApiPropertyOptional({
    description:
      'Interactive Kiosk App bound to this screen, or null. When set (a kiosk-role screen with an app assigned), the player runs the interactive overlay over its normal signage (the signage becomes the idle/attract layer). Null on every plain signage screen.',
    nullable: true,
    type: 'object',
    additionalProperties: true,
  })
  activeKioskApp!: import('@vewport/shared-types').PlayerKioskApp | null;

  @ApiProperty({
    description:
      "The organization's uploaded brand fonts (ADR 179), each { id, family, url, format }. " +
      'The player/renderer registers every entry via new FontFace(family, url, {display:"swap"}) ' +
      'BEFORE the design first-paint gate so operator text elements referencing a brand family ' +
      'render with the real face. Empty array when the org uploaded none. In TOKEN delivery mode ' +
      'each url is a stable /m/<token>/<key> path so it does not go stale across config refreshes.',
    type: 'array',
    isArray: true,
  })
  orgFonts!: import('@vewport/shared-types').OrgFont[];

  @ApiProperty({
    description:
      "The organization's ACTIVE third-party widget plugins (ADR 183), each " +
      '{ id, slug, version, entryUrl, mode, size, dataNeeds }. The renderer mounts a ' +
      'sandboxed plugin element by loading entryUrl in an <iframe sandbox="allow-scripts"> ' +
      '(SECURITY.md I-36) and driving it over the postMessage bridge. Empty array when the ' +
      'org has none. entryUrl is a stable /m/<token>/<key> gateway path in TOKEN mode.',
    type: 'array',
    isArray: true,
  })
  orgWidgetPlugins!: import('@vewport/shared-types').PlayerWidgetPlugin[];
}
