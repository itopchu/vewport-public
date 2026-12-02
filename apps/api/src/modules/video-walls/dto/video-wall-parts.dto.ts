import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import type {
  DirectElement,
  DirectElementKind,
  VideoWallPhysical,
  VideoWallRect,
  Zone,
} from '@vewport/shared-types';

/** Upper bound for any logical-pixel coordinate or extent on a video wall. */
const COORD_MAX = 60000;

/** The closed set of {@link DirectElementKind} values, for `@IsIn`. */
const DIRECT_ELEMENT_KINDS: readonly DirectElementKind[] = [
  'media',
  'text',
  'widget',
];

/**
 * An axis-aligned rectangle in the video wall's logical pixel space.
 *
 * `x` / `y` may be negative (an element can sit partly off-canvas);
 * `w` / `h` are non-negative. All four are bounded so a malformed
 * payload cannot store absurd coordinates.
 */
export class VideoWallRectDto implements VideoWallRect {
  @ApiProperty({ description: 'X offset, logical px', example: 0 })
  @Type(() => Number)
  @IsNumber()
  @Min(-COORD_MAX)
  @Max(COORD_MAX)
  x!: number;

  @ApiProperty({ description: 'Y offset, logical px', example: 0 })
  @Type(() => Number)
  @IsNumber()
  @Min(-COORD_MAX)
  @Max(COORD_MAX)
  y!: number;

  @ApiProperty({ description: 'Width, logical px', minimum: 0, example: 1920 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(COORD_MAX)
  w!: number;

  @ApiProperty({ description: 'Height, logical px', minimum: 0, example: 1080 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(COORD_MAX)
  h!: number;
}

/**
 * A rectangular content region of a video wall that plays a playlist.
 * `playlistId` is `null` when the zone has not yet been assigned content.
 */
export class ZoneDto implements Zone {
  @ApiProperty({
    description: 'Stable client-generated id, unique within the video wall',
    maxLength: 128,
    example: 'zone-left',
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 128)
  id!: string;

  @ApiProperty({ description: 'Human-readable zone name', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @Length(1, 255)
  name!: string;

  @ApiProperty({ description: 'Position + size within the video-wall canvas', type: VideoWallRectDto })
  @ValidateNested()
  @Type(() => VideoWallRectDto)
  rect!: VideoWallRectDto;

  @ApiProperty({
    description: 'Id of the playlist this zone plays, or null if unassigned',
    nullable: true,
    example: null,
  })
  @IsOptional()
  @IsString()
  playlistId!: string | null;

  @ApiPropertyOptional({
    description:
      'Legacy pre-camera-model field, accepted and stored verbatim but IGNORED by the resolver: content windows are wall-wide and tiles are pure viewports.',
    maxLength: 128,
    nullable: true,
    example: null,
  })
  @IsOptional()
  @IsString()
  @Length(1, 128)
  screenId?: string | null;
}

/**
 * A media / text / widget item placed directly on the video-wall canvas,
 * outside any zone. `payload` is a kind-specific, open-ended bag of
 * properties stored verbatim — the video-walls API does not interpret it.
 */
export class DirectElementDto implements DirectElement {
  @ApiProperty({
    description: 'Stable client-generated id, unique within the video wall',
    maxLength: 128,
    example: 'el-logo',
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 128)
  id!: string;

  @ApiProperty({
    description: 'Discriminates how `payload` should be interpreted',
    enum: DIRECT_ELEMENT_KINDS,
    example: 'media',
  })
  @IsIn(DIRECT_ELEMENT_KINDS)
  kind!: DirectElementKind;

  @ApiProperty({ description: 'Position + size within the video-wall canvas', type: VideoWallRectDto })
  @ValidateNested()
  @Type(() => VideoWallRectDto)
  rect!: VideoWallRectDto;

  @ApiProperty({
    description: 'Kind-specific properties, stored verbatim',
    type: 'object',
    additionalProperties: true,
  })
  @IsObject()
  payload!: Record<string, unknown>;
}

/**
 * Real-world physical dimensions of a bound screen, in millimetres —
 * used for bezel-accurate video-wall compositing.
 */
export class VideoWallPhysicalDto implements VideoWallPhysical {
  @ApiProperty({ description: 'Total panel width incl. bezel, mm', minimum: 0, maximum: COORD_MAX })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(COORD_MAX)
  widthMm!: number;

  @ApiProperty({ description: 'Total panel height incl. bezel, mm', minimum: 0, maximum: COORD_MAX })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(COORD_MAX)
  heightMm!: number;

  @ApiProperty({ description: 'Top bezel thickness, mm', minimum: 0, maximum: COORD_MAX })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(COORD_MAX)
  bezelTopMm!: number;

  @ApiProperty({ description: 'Right bezel thickness, mm', minimum: 0, maximum: COORD_MAX })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(COORD_MAX)
  bezelRightMm!: number;

  @ApiProperty({ description: 'Bottom bezel thickness, mm', minimum: 0, maximum: COORD_MAX })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(COORD_MAX)
  bezelBottomMm!: number;

  @ApiProperty({ description: 'Left bezel thickness, mm', minimum: 0, maximum: COORD_MAX })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(COORD_MAX)
  bezelLeftMm!: number;
}

/** Upper bounds on each collection — a guard against unbounded payloads. */
export const VIDEO_WALL_ZONES_MAX = 64;
export const VIDEO_WALL_ELEMENTS_MAX = 256;
