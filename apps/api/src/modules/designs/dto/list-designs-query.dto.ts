import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsIn,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DESIGN_SORT_FIELDS, DesignStatus, SortOrder, type DesignSortField } from '@vewport/shared-types';

/**
 * Keyset pagination query. `cursor` is an opaque base64 token encoding
 * `{ createdAt, id }` of the last row in the previous page. The server
 * issues the token and the client sends it back unchanged.
 */
export class ListDesignsQueryDto {
  @ApiPropertyOptional({
    description: 'Items per page',
    minimum: 1,
    maximum: 100,
    default: 20,
  })
  @IsOptional()
  @Transform(({ value }) => (value === undefined || value === null || value === '' ? 20 : Number(value)))
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 20;

  @ApiPropertyOptional({
    description: 'Sort key. Defaults to createdAt.',
    enum: DESIGN_SORT_FIELDS,
    default: 'createdAt',
  })
  @IsOptional()
  @IsIn(DESIGN_SORT_FIELDS)
  sortBy?: DesignSortField;

  @ApiPropertyOptional({
    description: 'Sort direction.',
    enum: SortOrder,
    default: SortOrder.DESC,
  })
  @IsOptional()
  @IsEnum(SortOrder)
  sortOrder: SortOrder = SortOrder.DESC;

  @ApiPropertyOptional({
    description: 'Opaque cursor from the previous page response (`nextCursor`).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @ApiPropertyOptional({
    description: 'Filter by status',
    enum: DesignStatus,
  })
  @IsOptional()
  @IsEnum(DesignStatus)
  status?: DesignStatus;

  @ApiPropertyOptional({
    description: 'Case-insensitive substring match against the design name',
    maxLength: 255,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(255)
  search?: string;
}
