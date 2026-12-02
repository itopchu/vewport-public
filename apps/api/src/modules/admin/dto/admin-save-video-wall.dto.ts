import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  DirectElementDto,
  VIDEO_WALL_ELEMENTS_MAX,
  VIDEO_WALL_ZONES_MAX,
  ZoneDto,
} from '../../video-walls/dto/video-wall-parts.dto';

/**
 * Body shape for `PATCH /admin/video-walls/:id` — the platform-admin wholesale
 * video-wall save. Mirrors the tenant {@link UpdateVideoWallDto} field shapes
 * (same nested {@link ZoneDto} / {@link DirectElementDto} validation + the same
 * array caps) so the admin write path can reuse the tenant
 * `VideoWallsService.update`, keeping the wall-room tile fan-out intact.
 *
 * Unlike the design / composition canvas saves there is NO `expectedVersion`:
 * video walls have no version column — the save is last-writer-wins, like
 * playlists. The editor loads the FULL working copy then writes it back, so the
 * supplied `zones` / `elements` arrays REPLACE the persisted JSONB collections
 * wholesale.
 *
 * CRITICAL scope note: a wall's physical panels are wall-native TILES with
 * their own lifecycle endpoints (`/admin/video-walls/:id/tiles`), NOT part of
 * this PATCH — this body carries only the wall itself (name / canvas size /
 * zones / elements).
 */
export class AdminSaveVideoWallDto {
  @ApiPropertyOptional({
    description: 'New video-wall name',
    minLength: 1,
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name?: string;

  @ApiPropertyOptional({
    description: 'Virtual-canvas width in logical px (Phase 8 camera model)',
    example: 1920,
    minimum: 1,
    maximum: 30720,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30720)
  virtualW?: number;

  @ApiPropertyOptional({
    description: 'Virtual-canvas height in logical px (Phase 8 camera model)',
    example: 1080,
    minimum: 1,
    maximum: 30720,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30720)
  virtualH?: number;

  @ApiPropertyOptional({
    description: 'Replacement playlist-backed content regions (wholesale).',
    type: [ZoneDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(VIDEO_WALL_ZONES_MAX)
  @ValidateNested({ each: true })
  @Type(() => ZoneDto)
  zones?: ZoneDto[];

  @ApiPropertyOptional({
    description: 'Replacement direct-on-canvas elements (wholesale).',
    type: [DirectElementDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(VIDEO_WALL_ELEMENTS_MAX)
  @ValidateNested({ each: true })
  @Type(() => DirectElementDto)
  elements?: DirectElementDto[];
}
