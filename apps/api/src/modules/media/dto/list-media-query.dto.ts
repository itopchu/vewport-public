import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsIn,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MEDIA_SORT_FIELDS, MediaType, SortOrder, type MediaSortField } from '@vewport/shared-types';

export class ListMediaQueryDto {
  @ApiPropertyOptional({
    description: 'Items per page',
    minimum: 1,
    maximum: 100,
    default: 24,
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null || value === '' ? 24 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 24;

  @ApiPropertyOptional({
    description: 'Sort key. Defaults to createdAt.',
    enum: MEDIA_SORT_FIELDS,
    default: 'createdAt',
  })
  @IsOptional()
  @IsIn(MEDIA_SORT_FIELDS)
  sortBy?: MediaSortField;

  @ApiPropertyOptional({
    description: 'Sort direction.',
    enum: SortOrder,
    default: SortOrder.DESC,
  })
  @IsOptional()
  @IsEnum(SortOrder)
  sortOrder: SortOrder = SortOrder.DESC;

  @ApiPropertyOptional({ description: 'Opaque cursor from previous response.' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @ApiPropertyOptional({ description: 'Case-insensitive substring match on file name', maxLength: 512 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(512)
  q?: string;

  @ApiPropertyOptional({ description: 'Filter by media type', enum: MediaType })
  @IsOptional()
  @IsEnum(MediaType)
  mediaType?: MediaType;

  @ApiPropertyOptional({
    description:
      'Folder scope for the listing (RFC §9). ABSENT ⇒ all of the org (every ' +
      'folder, unscoped — the legacy behaviour). The literal "root" (or an ' +
      'empty string) ⇒ only entries at the org root (folderId IS NULL). A ' +
      'folder UUID ⇒ only the entries directly inside that folder. The chosen ' +
      'value is matched verbatim; "root" is the reserved sentinel for the root.',
    example: 'root',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(64)
  folderId?: string;

  @ApiPropertyOptional({
    description: 'Comma-separated tag list — returns assets that have ALL listed tags.',
    type: [String],
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (Array.isArray(value)) return value as string[];
    if (typeof value === 'string') {
      return value
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
    }
    return undefined;
  })
  @IsArray()
  @IsString({ each: true })
  tags?: string[];
}
