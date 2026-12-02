import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CatalogSectionDto {
  @ApiPropertyOptional({ description: 'Stable id; generated server-side when absent.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  id?: string;

  @ApiProperty({ maxLength: 120 })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ minimum: 0, description: 'Sort order within the catalog.' })
  @IsInt()
  @Min(0)
  position!: number;
}

export class CatalogItemDto {
  @ApiPropertyOptional({ description: 'Stable id; generated server-side when absent.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  id?: string;

  @ApiProperty({ maxLength: 160 })
  @IsString()
  @Length(1, 160)
  name!: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ minimum: 0, description: 'Price in integer minor units (e.g. cents).' })
  @IsInt()
  @Min(0)
  priceMinor!: number;

  @ApiPropertyOptional({ default: false, description: 'Sold-out ("86") styling.' })
  @IsOptional()
  @IsBoolean()
  soldOut?: boolean;

  @ApiPropertyOptional({ nullable: true, maxLength: 2048 })
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @MaxLength(2048)
  imageUrl?: string;

  @ApiPropertyOptional({ nullable: true, description: 'Section id this item belongs to.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sectionId?: string;
}

/**
 * Body for `POST /v1/kiosk/catalogs`. Creates a MANUAL (operator-entered)
 * catalog. Item/section ids are generated server-side when omitted. Per-item
 * currency defaults to the catalog currency.
 */
export class CreateCatalogDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ description: 'ISO-4217 currency code.', example: 'EUR', minLength: 3, maxLength: 3 })
  @IsString()
  @Length(3, 3)
  currency!: string;

  @ApiProperty({ type: [CatalogSectionDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CatalogSectionDto)
  sections!: CatalogSectionDto[];

  @ApiProperty({ type: [CatalogItemDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CatalogItemDto)
  items!: CatalogItemDto[];
}

/** Body for `PATCH /v1/kiosk/catalogs/:id`. */
export class UpdateCatalogDto extends PartialType(CreateCatalogDto) {}
