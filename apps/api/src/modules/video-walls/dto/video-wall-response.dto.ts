import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type {
  DirectElement,
  VideoWall as VideoWallType,
  Zone,
} from '@vewport/shared-types';
import { VideoWall } from '../entities/video-wall.entity';
import { DirectElementDto, ZoneDto } from './video-wall-parts.dto';

/**
 * Response envelope for a single video wall.
 *
 * A single `from()` projection — unlike designs there is no heavy-vs-
 * light split: a video wall's JSONB collections are the video wall, and a
 * video-wall manager needs them in the list view as much as the detail
 * view. `createdAt` / `updatedAt` are serialized to ISO-8601 strings,
 * so the DTO matches the `VideoWall` shared type exactly.
 *
 * `tileCount` is computed server-side (a grouped COUNT over
 * `video_wall_tiles` — one query for a whole list page, never N+1) so the
 * dashboard can badge "N tiles" without fetching the tile collection; the
 * tiles themselves are served by `GET /v1/video-walls/:id/tiles`.
 */
export class VideoWallResponseDto implements VideoWallType {
  @ApiProperty({ description: 'VideoWall id (UUID)', format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Owning organization id (UUID)', format: 'uuid' })
  organizationId!: string;

  @ApiProperty({ description: 'Display name' })
  name!: string;

  @ApiProperty({
    description: 'Virtual-canvas width in logical px (Phase 8 camera model)',
    example: 1920,
  })
  virtualW!: number;

  @ApiProperty({
    description: 'Virtual-canvas height in logical px (Phase 8 camera model)',
    example: 1080,
  })
  virtualH!: number;

  @ApiProperty({ description: 'Playlist-backed content regions', type: [ZoneDto] })
  zones!: Zone[];

  @ApiProperty({
    description: 'Items placed directly on the canvas',
    type: [DirectElementDto],
  })
  elements!: DirectElement[];

  @ApiProperty({
    description:
      'Number of wall-native tiles belonging to this wall (served by GET /v1/video-walls/:id/tiles)',
    example: 4,
  })
  tileCount!: number;

  @ApiPropertyOptional({
    description: 'Low-res preview thumbnail URL, or null until generated',
    nullable: true,
  })
  thumbnailUrl!: string | null;

  @ApiPropertyOptional({ description: 'Creator user id (UUID)', nullable: true })
  createdById!: string | null;

  @ApiPropertyOptional({
    description: 'Last editor user id (UUID)',
    nullable: true,
  })
  lastEditedById!: string | null;

  @ApiProperty({ description: 'Created at (ISO 8601)' })
  createdAt!: string;

  @ApiProperty({ description: 'Updated at (ISO 8601)' })
  updatedAt!: string;

  /**
   * Map a persisted {@link VideoWall} entity to its API response shape.
   * `tileCount` is supplied by the caller (the controller batches one grouped
   * count query per request via `VideoWallsService.countTilesByWall`).
   */
  static from(entity: VideoWall, tileCount: number): VideoWallResponseDto {
    const dto = new VideoWallResponseDto();
    dto.id = entity.id;
    dto.organizationId = entity.organizationId;
    dto.name = entity.name;
    dto.virtualW = entity.virtualW;
    dto.virtualH = entity.virtualH;
    dto.zones = entity.zones ?? [];
    dto.elements = entity.elements ?? [];
    dto.tileCount = tileCount;
    dto.thumbnailUrl = entity.thumbnailUrl ?? null;
    dto.createdById = entity.createdById;
    dto.lastEditedById = entity.lastEditedById;
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}
