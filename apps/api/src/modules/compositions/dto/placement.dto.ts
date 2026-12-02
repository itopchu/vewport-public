import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  type PlacementContent,
  type PlacementContentKind,
  type PlacementFitMode,
  PLACEMENT_CONTENT_KINDS,
  PLACEMENT_FIT_MODES,
} from '@vewport/shared-types';

/**
 * Position + size of a placement on the composition canvas (canvas
 * pixels). Numbers must be finite (NaN / ±Infinity rejected); `w`/`h`
 * are strictly positive.
 */
export class PlacementTransformDto {
  @ApiProperty({ description: 'X offset in canvas pixels' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  x!: number;

  @ApiProperty({ description: 'Y offset in canvas pixels' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  y!: number;

  @ApiProperty({ description: 'Width in canvas pixels', minimum: 1 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(1)
  w!: number;

  @ApiProperty({ description: 'Height in canvas pixels', minimum: 1 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(1)
  h!: number;

  @ApiPropertyOptional({
    description: 'Rotation in degrees clockwise about the centre',
    minimum: -360,
    maximum: 360,
  })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-360)
  @Max(360)
  rotation?: number;

  @ApiProperty({ description: 'Explicit stacking order; higher draws on top' })
  @IsInt()
  @Min(0)
  @Max(9999)
  zIndex!: number;
}

/**
 * Discriminated content union base. The discriminator `kind` is
 * constrained to the four safe kinds — `composition` is deliberately
 * NOT permitted, which makes a transitive Composition→Composition
 * reference cycle structurally impossible (plan Risk #1).
 */
export abstract class PlacementContentDto {
  @ApiProperty({
    description: 'Content kind discriminator',
    enum: PLACEMENT_CONTENT_KINDS as unknown as string[],
  })
  @IsIn(PLACEMENT_CONTENT_KINDS)
  kind!: PlacementContentKind;
}

export class DesignPlacementContentDto extends PlacementContentDto {
  declare kind: 'design';

  @ApiProperty({ description: 'Referenced design id', format: 'uuid' })
  @IsUUID()
  designId!: string;
}

export class MediaPlacementContentDto extends PlacementContentDto {
  declare kind: 'media';

  @ApiProperty({ description: 'Referenced media asset id', format: 'uuid' })
  @IsUUID()
  mediaAssetId!: string;

  @ApiPropertyOptional({
    description:
      'Video sound: mute this placement. Omitted ⇒ muted (signage default). Ignored for image media.',
  })
  @IsOptional()
  @IsBoolean()
  muted?: boolean;

  @ApiPropertyOptional({
    description:
      'Video sound: playback volume 0..1 (only audible when not muted). Omitted ⇒ full. Ignored for image media.',
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  volume?: number;
}

export class WidgetPlacementContentDto extends PlacementContentDto {
  declare kind: 'widget';

  @ApiProperty({ description: 'Widget runtime type', maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  widgetType!: string;

  @ApiProperty({
    description: 'Opaque widget configuration object',
    type: 'object',
    additionalProperties: true,
  })
  @IsObject()
  config!: Record<string, unknown>;
}

export class LivestreamPlacementContentDto extends PlacementContentDto {
  declare kind: 'livestream';

  @ApiProperty({ description: 'Livestream / embed URL (http or https)', maxLength: 2048 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  url!: string;
}

export class EmbedPlacementContentDto extends PlacementContentDto {
  declare kind: 'embed';

  @ApiPropertyOptional({
    description:
      'Optional referenced EMBED media asset id. When set, the resolver prefers that asset\'s externalUrl so an edit propagates; the inline `url` is the fallback.',
    format: 'uuid',
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  mediaAssetId?: string | null;

  @ApiProperty({ description: 'External embed URL (http or https)', maxLength: 2048 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  url!: string;
}

export class StreamPlacementContentDto extends PlacementContentDto {
  declare kind: 'stream';

  @ApiProperty({
    description:
      'Referenced STREAM media asset id. The stream URL, protocol, and (encrypted) auth all live on the saved asset — so the secret is managed in one place and never travels in a placement.',
    format: 'uuid',
  })
  @IsUUID()
  mediaAssetId!: string;
}

/**
 * A single placement. `id` is client-generated and restricted to a safe
 * slug charset so it can be used directly as a stable DOM/React key by
 * the renderer without escaping.
 */
export class PlacementDto {
  @ApiProperty({
    description: 'Client-generated stable id (slug charset, ≤64 chars)',
    maxLength: 64,
  })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, {
    message: 'placement id must match ^[A-Za-z0-9_-]{1,64}$',
  })
  id!: string;

  @ApiPropertyOptional({ description: 'Optional human label', maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiProperty({ description: 'Transform rectangle', type: PlacementTransformDto })
  @ValidateNested()
  @Type(() => PlacementTransformDto)
  transform!: PlacementTransformDto;

  @ApiProperty({
    description:
      'Referenced content (design | media | widget | livestream). A placement may never reference another composition.',
    oneOf: [
      { $ref: '#/components/schemas/DesignPlacementContentDto' },
      { $ref: '#/components/schemas/MediaPlacementContentDto' },
      { $ref: '#/components/schemas/WidgetPlacementContentDto' },
      { $ref: '#/components/schemas/LivestreamPlacementContentDto' },
      { $ref: '#/components/schemas/EmbedPlacementContentDto' },
      { $ref: '#/components/schemas/StreamPlacementContentDto' },
    ],
  })
  @ValidateNested()
  @Type(() => PlacementContentDto, {
    keepDiscriminatorProperty: true,
    discriminator: {
      property: 'kind',
      subTypes: [
        { value: DesignPlacementContentDto, name: 'design' },
        { value: MediaPlacementContentDto, name: 'media' },
        { value: WidgetPlacementContentDto, name: 'widget' },
        { value: LivestreamPlacementContentDto, name: 'livestream' },
        { value: EmbedPlacementContentDto, name: 'embed' },
        { value: StreamPlacementContentDto, name: 'stream' },
      ],
    },
  })
  content!: PlacementContent;

  @ApiProperty({ description: 'Fit mode', enum: PLACEMENT_FIT_MODES as unknown as string[] })
  @IsIn(PLACEMENT_FIT_MODES)
  fitMode!: PlacementFitMode;

  @ApiPropertyOptional({ description: 'Opacity 0..1', minimum: 0, maximum: 1 })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  opacity?: number;
}
