import type { VideoWallPhysical, VideoWallRect } from './video-wall';

/**
 * VideoWallTile — a first-class, viewport-only tile of a video wall.
 *
 * The video-wall "full fork": a tile is its OWN entity (the `video_wall_tiles`
 * table), structurally separate from the `screens` system. A tile is a pure
 * camera onto the wall's virtual canvas — it has a name, an aspect ratio, a
 * `viewport` rectangle (the slice of the canvas it renders), and its own
 * pairing / heartbeat identity. It carries NO playlist of its own: like every
 * tile it shows whichever wall-wide content windows its viewport overlaps (the
 * CSS-crop camera model).
 *
 * This replaced the legacy model where a tile was a `screens` row pinned to a
 * screen-binding viewport on the wall. Tiles decouple wall display from the
 * standalone screen/pairing system: "add a tile" asks only for a NAME and a
 * RATIO; the slug, resolution, device, and pairing are all established during
 * setup. The cutover (fork P7) removed the legacy model from code entirely —
 * tiles are the ONLY way a wall reaches a physical panel.
 */

/** Lifecycle of a wall tile's paired device. */
export type VideoWallTileStatus = 'pairing' | 'online' | 'offline';

/** Panel orientation of a tile (mirrors the screen orientation values). */
export type VideoWallTileOrientation = 'landscape' | 'portrait';

/**
 * A persisted video-wall tile, as it will be returned by the (Phase 2+)
 * `/v1/video-walls/:wallId/tiles` API. Server-only fields (the device token
 * hash, the owning user id) are NEVER on the wire — exactly as `Screen` never
 * ships `tokenHash`.
 *
 * `createdAt` / `updatedAt` / `lastSeenAt` are ISO-8601 strings on the wire.
 */
export interface VideoWallTile {
  /** UUID primary key. */
  id: string;
  /** Owning video wall id. */
  videoWallId: string;
  /** Owning organization id — every tile is org-scoped. */
  organizationId: string;
  /** Human-readable tile name (e.g. "Tile 1") — the "NAME" of add-tile. */
  name: string;
  /** Stable, globally-unique slug for the tile's player URL. */
  slug: string;
  /** Aspect-ratio numerator (the "RATIO" of add-tile, reduced). */
  aspectW: number;
  /** Aspect-ratio denominator. */
  aspectH: number;
  /** Native panel pixel width — drives auto-tiling + the camera-crop scale. */
  resolutionW: number;
  /** Native panel pixel height. */
  resolutionH: number;
  /** Panel orientation. */
  orientation: VideoWallTileOrientation;
  /** The slice of the wall canvas this tile renders (logical px). */
  viewport: VideoWallRect;
  /** Optional real-world panel + bezel dimensions for bezel-accurate compositing. */
  physical: VideoWallPhysical | null;
  /** Stable display/order index within the wall, independent of createdAt. */
  positionIndex: number;
  /** Lifecycle of the paired device. */
  status: VideoWallTileStatus;
  /** Operator on/off switch — a disabled tile is retained but inactive. */
  enabled: boolean;
  /** Last heartbeat timestamp (ISO-8601), or null if never seen. */
  lastSeenAt: string | null;
  /** Creation timestamp, ISO-8601. */
  createdAt: string;
  /** Last-modification timestamp, ISO-8601. */
  updatedAt: string;
}

/**
 * Request body for `POST /v1/video-walls/:wallId/tiles` (Phase 2). Encodes the
 * "add tile asks ONLY for a name + ratio" contract — everything else (slug,
 * viewport, resolution, pairing) is derived or established during setup.
 */
export interface CreateVideoWallTileRequest {
  /** Human-readable tile name. */
  name: string;
  /** Aspect-ratio numerator — omitted defaults to 16. */
  aspectW?: number;
  /** Aspect-ratio denominator — omitted defaults to 9. */
  aspectH?: number;
}

/**
 * Dashboard-namespace event name for live tile presence (fork follow-up F2).
 * Mirrors the screen `screen:status` broadcast: emitted to the org's status
 * room whenever a tile's device connects, heartbeats, or disconnects, so the
 * wall editor's tile inspector / "awaiting pairing" chip update without a
 * refetch. Follows the `VIDEOWALL_TICK_EVENT` constant pattern.
 */
export const TILE_STATUS_EVENT = 'tile:status' as const;

/**
 * Payload of {@link TILE_STATUS_EVENT}. The tile analogue of the screen
 * status update (`screen:status`): identity, owning wall (so a listener can
 * scope to the wall it is editing), the new lifecycle status, and the last
 * heartbeat timestamp (ISO-8601, or null if never seen).
 */
export interface TileStatusEvent {
  tileId: string;
  videoWallId: string;
  status: VideoWallTileStatus;
  lastSeenAt: string | null;
}

/** Request body for `PATCH /v1/video-walls/:wallId/tiles/:tileId` (Phase 2). */
export interface UpdateVideoWallTileRequest {
  /** New name. */
  name?: string;
  /** New aspect-ratio numerator. */
  aspectW?: number;
  /** New aspect-ratio denominator. */
  aspectH?: number;
  /** Replacement viewport rectangle. */
  viewport?: VideoWallRect;
  /** Replacement physical/bezel metadata, or null to clear it. */
  physical?: VideoWallPhysical | null;
  /** New display/order index. */
  positionIndex?: number;
  /** Operator on/off switch. */
  enabled?: boolean;
}
