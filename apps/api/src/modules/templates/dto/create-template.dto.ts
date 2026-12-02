import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
} from 'class-validator';
import { TemplateCategory } from '@vewport/shared-types';

/**
 * Body for `POST /v1/templates` - "save current design as a reusable
 * organization-level template".
 *
 * `fromDesignId` MUST reference a Design owned by the caller's
 * organization; the service verifies tenant ownership before cloning
 * `canvasData` / `animationData` / `width` / `height` onto the new row.
 */
export class CreateTemplateDto {
  @ApiProperty({
    description: 'Display name for the new template',
    example: 'Our spring sale layout',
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
    description: 'Optional description shown in the gallery card',
    maxLength: 2000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({
    description: 'Category used to slot this template in the gallery',
    enum: TemplateCategory,
  })
  @IsEnum(TemplateCategory)
  category!: TemplateCategory;

  @ApiProperty({
    description:
      "UUID of an existing Design in the caller's organization whose canvas will be cloned into the new template.",
    format: 'uuid',
  })
  @IsUUID()
  fromDesignId!: string;
}
