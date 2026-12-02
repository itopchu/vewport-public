import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import { ScreenOrientation } from '@vewport/shared-types';

export class CreateScreenDto {
  @ApiProperty({
    description: 'Screen display name',
    example: 'Lobby TV — North Entrance',
    maxLength: 120,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 120)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string;

  // NOTE: orientation/resolutionW/resolutionH have entity-level @Column
  // defaults (LANDSCAPE, 1920, 1080). Do NOT set class-property defaults
  // here — they'd be inherited by UpdateScreenDto via PartialType and
  // silently overwrite stored values when a PATCH body omits these
  // fields. (Caught when foolproof "patch only dirty fields" exposed
  // the latent corruption.)
  @ApiPropertyOptional({
    description: 'Screen orientation',
    enum: ScreenOrientation,
    default: ScreenOrientation.LANDSCAPE,
  })
  @IsOptional()
  @IsEnum(ScreenOrientation)
  orientation?: ScreenOrientation;

  @ApiPropertyOptional({
    description: 'Canvas width in pixels',
    minimum: 320,
    maximum: 7680,
    default: 1920,
    example: 1920,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(320)
  @Max(7680)
  resolutionW?: number;

  @ApiPropertyOptional({
    description: 'Canvas height in pixels',
    minimum: 240,
    maximum: 4320,
    default: 1080,
    example: 1080,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(240)
  @Max(4320)
  resolutionH?: number;

  @ApiPropertyOptional({
    description: 'Optional screen-group UUID to assign at creation time',
    format: 'uuid',
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  currentGroupId?: string;

  @ApiPropertyOptional({
    description:
      'Site (location) UUID this screen belongs to. When omitted the org\'s default site is used. Must name a site in the caller\'s organization.',
    format: 'uuid',
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  siteId?: string;

  @ApiPropertyOptional({
    description:
      'Free-form metadata (device model, OS version, app version, etc). Stored as JSONB.',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}
