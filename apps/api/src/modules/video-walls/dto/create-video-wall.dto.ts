import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import type { CreateVideoWallRequest } from '@vewport/shared-types';
import {
  DirectElementDto,
  VIDEO_WALL_ELEMENTS_MAX,
  VIDEO_WALL_ZONES_MAX,
  ZoneDto,
} from './video-wall-parts.dto';

/**
 * Request body for `POST /v1/video-walls`.
 *
 * `zones` / `elements` are optional — an omitted collection persists as an
 * empty array. When supplied, each entry is fully validated via its nested
 * DTO ({@link ZoneDto}, {@link DirectElementDto}). Physical panels are NOT
 * part of this body — they are first-class tiles managed via
 * `/v1/video-walls/:id/tiles`.
 */
export class CreateVideoWallDto implements CreateVideoWallRequest {
  @ApiProperty({
    description: 'VideoWall name',
    example: 'Lobby video wall',
    minLength: 1,
    maxLength: 255,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 255)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string;

  @ApiPropertyOptional({
    description:
      'Virtual-canvas width in logical px (Phase 8 camera model) — omitted defaults to 1920',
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
    description:
      'Virtual-canvas height in logical px (Phase 8 camera model) — omitted defaults to 1080',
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
    description: 'Initial playlist-backed content regions',
    type: [ZoneDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(VIDEO_WALL_ZONES_MAX)
  @ValidateNested({ each: true })
  @Type(() => ZoneDto)
  zones?: ZoneDto[];

  @ApiPropertyOptional({
    description: 'Initial items placed directly on the canvas',
    type: [DirectElementDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(VIDEO_WALL_ELEMENTS_MAX)
  @ValidateNested({ each: true })
  @Type(() => DirectElementDto)
  elements?: DirectElementDto[];
}
