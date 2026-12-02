import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type {
  VideoWallPhysical,
  VideoWallRect,
  VideoWallTile as VideoWallTileType,
  VideoWallTileOrientation,
  VideoWallTileStatus,
} from '@vewport/shared-types';
import { VideoWallTile } from '../entities/video-wall-tile.entity';
import { VideoWallPhysicalDto, VideoWallRectDto } from './video-wall-parts.dto';

/**
 * Response envelope for a single video-wall tile.
 *
 * Implements the `VideoWallTile` shared type EXACTLY — the server-only device
 * columns (`tokenHash`, `createdByUserId`, `tokenIssuedAt`, `lastIp`,
 * `userAgent`, `migratedFromScreenId`) are NEVER projected, mirroring how
 * `ScreenResponseDto` never ships a screen's `tokenHash`. `createdAt` /
 * `updatedAt` / `lastSeenAt` are serialized to ISO-8601 strings.
 */
export class VideoWallTileResponseDto implements VideoWallTileType {
  @ApiProperty({ description: 'Tile id (UUID)', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning video wall id (UUID)', format: 'uuid' })
  videoWallId!: string;

  @ApiProperty({ description: 'Owning organization id (UUID)', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({ description: 'Human-readable tile name' })
  name!: string;

  @ApiProperty({ description: 'Stable, globally-unique slug for the tile player URL' })
  slug!: string;

  @ApiProperty({ description: 'Aspect-ratio numerator', example: 16 })
  aspectW!: number;

  @ApiProperty({ description: 'Aspect-ratio denominator', example: 9 })
  aspectH!: number;

  @ApiProperty({ description: 'Native panel pixel width', example: 1920 })
  resolutionW!: number;

  @ApiProperty({ description: 'Native panel pixel height', example: 1080 })
  resolutionH!: number;

  @ApiProperty({
    description: 'Panel orientation',
    enum: ['landscape', 'portrait'],
    example: 'landscape',
  })
  orientation!: VideoWallTileOrientation;

  @ApiProperty({
    description: 'The slice of the wall canvas this tile renders (logical px)',
    type: VideoWallRectDto,
  })
  viewport!: VideoWallRect;

  @ApiPropertyOptional({
    description: 'Optional real-world panel + bezel dimensions for bezel-accurate compositing',
    type: VideoWallPhysicalDto,
    nullable: true,
  })
  physical!: VideoWallPhysical | null;

  @ApiProperty({ description: 'Stable display/order index within the wall', example: 0 })
  positionIndex!: number;

  @ApiProperty({
    description: 'Lifecycle of the paired device',
    enum: ['pairing', 'online', 'offline'],
    example: 'pairing',
  })
  status!: VideoWallTileStatus;

  @ApiProperty({ description: 'Operator on/off switch', example: true })
  enabled!: boolean;

  @ApiPropertyOptional({
    description: 'Last heartbeat timestamp (ISO 8601), or null if never seen',
    nullable: true,
  })
  lastSeenAt!: string | null;

  @ApiProperty({ description: 'Created at (ISO 8601)' })
  createdAt!: string;

  @ApiProperty({ description: 'Updated at (ISO 8601)' })
  updatedAt!: string;

  /**
   * Map a persisted {@link VideoWallTile} entity to its API response shape —
   * deliberately omitting every device/pairing column so the token hash and
   * the owning user id never reach the wire.
   */
  static from(entity: VideoWallTile): VideoWallTileResponseDto {
    const dto = new VideoWallTileResponseDto();
    dto.id = entity.id;
    dto.videoWallId = entity.videoWallId;
    dto.organizationId = entity.organizationId;
    dto.name = entity.name;
    dto.slug = entity.slug;
    dto.aspectW = entity.aspectW;
    dto.aspectH = entity.aspectH;
    dto.resolutionW = entity.resolutionW;
    dto.resolutionH = entity.resolutionH;
    dto.orientation = entity.orientation;
    dto.viewport = entity.viewport;
    dto.physical = entity.physical ?? null;
    dto.positionIndex = entity.positionIndex;
    dto.status = entity.status;
    dto.enabled = entity.enabled;
    dto.lastSeenAt = entity.lastSeenAt ? entity.lastSeenAt.toISOString() : null;
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}
