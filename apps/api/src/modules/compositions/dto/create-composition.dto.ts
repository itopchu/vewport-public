import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  COMPOSITION_CANVAS_MAX_HEIGHT,
  COMPOSITION_CANVAS_MAX_WIDTH,
  COMPOSITION_CANVAS_MIN_HEIGHT,
  COMPOSITION_CANVAS_MIN_WIDTH,
} from '@vewport/shared-types';
import { AudioTrackDto } from './audio-track.dto';

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * Create an empty composition (no placements). Placements are written
 * separately via `PUT /:id/placements`, mirroring the Design
 * create-then-saveCanvas split.
 */
export class CreateCompositionDto {
  @ApiProperty({
    description: 'Composition name',
    example: 'Lobby — daily specials page',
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
    description: 'Optional description',
    maxLength: 2000,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({
    description: 'Canvas width in pixels',
    minimum: COMPOSITION_CANVAS_MIN_WIDTH,
    maximum: COMPOSITION_CANVAS_MAX_WIDTH,
    example: 1920,
  })
  @Type(() => Number)
  @IsInt()
  @Min(COMPOSITION_CANVAS_MIN_WIDTH)
  @Max(COMPOSITION_CANVAS_MAX_WIDTH)
  canvasW!: number;

  @ApiProperty({
    description: 'Canvas height in pixels',
    minimum: COMPOSITION_CANVAS_MIN_HEIGHT,
    maximum: COMPOSITION_CANVAS_MAX_HEIGHT,
    example: 1080,
  })
  @Type(() => Number)
  @IsInt()
  @Min(COMPOSITION_CANVAS_MIN_HEIGHT)
  @Max(COMPOSITION_CANVAS_MAX_HEIGHT)
  canvasH!: number;

  @ApiPropertyOptional({
    description: 'Background colour as a hex string (#rgb / #rrggbb / #rrggbbaa)',
    example: '#0a0a0a',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @Matches(HEX_COLOR, {
    message: 'backgroundColor must be a hex colour (#rgb, #rrggbb or #rrggbbaa)',
  })
  backgroundColor?: string;

  @ApiPropertyOptional({
    description:
      'Optional background audio track (references an AUDIO media asset).',
    type: AudioTrackDto,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AudioTrackDto)
  audioTrack?: AudioTrackDto;
}
