import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';
import { TemplateCategory } from '@vewport/shared-types';

/**
 * Body for `PATCH /v1/templates/:id` — edit metadata of a user-owned
 * template (name, description, category). Canvas data and thumbnail
 * are intentionally NOT updatable here: a template is a snapshot of a
 * design at a point in time. To "re-snapshot", create a new template
 * from the current design and delete the old one.
 *
 * All fields are optional; absent fields keep their existing value.
 */
export class UpdateTemplateDto {
  @ApiPropertyOptional({
    description: 'New display name for the template',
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
    description: 'Description shown in the gallery card. Pass an empty string to clear.',
    maxLength: 2000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({
    description: 'Category used to slot this template in the gallery',
    enum: TemplateCategory,
  })
  @IsOptional()
  @IsEnum(TemplateCategory)
  category?: TemplateCategory;
}
