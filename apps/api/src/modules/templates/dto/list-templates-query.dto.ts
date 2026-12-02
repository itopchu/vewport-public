import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { TemplateCategory } from '@vewport/shared-types';

/**
 * Query params for `GET /v1/templates`.
 * Uses offset pagination (page/pageSize) to match the `DesignTemplatesListPage`
 * contract in shared-types �?" the gallery is typically browsed in whole pages,
 * not infinitely scrolled, so we don't need keyset cursors here.
 */
export class ListTemplatesQueryDto {
  @ApiPropertyOptional({
    description: 'Filter by category',
    enum: TemplateCategory,
  })
  @IsOptional()
  @IsEnum(TemplateCategory)
  category?: TemplateCategory;

  @ApiPropertyOptional({
    description: 'Substring match on template name (case-insensitive)',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  q?: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === undefined || value === null || value === '' ? 1 : Number(value),
  )
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === undefined || value === null || value === '' ? 50 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 50;
}
